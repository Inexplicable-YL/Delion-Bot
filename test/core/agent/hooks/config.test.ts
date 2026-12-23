import {
  hookVersions,
  hookVersion,
  clearHookVersions,
} from '../../../../src/core/agent/hooks/config-history';
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { provideTestHostPorts } from '../../host-mock';
import {
  hookConfig,
  reviewHookConfig,
  updateHookConfig,
} from '../../../../src/core/agent/hooks/config';
import { SessionHooks, hookHistory } from '../../../../src/core/agent/hooks/runner';

let root: string;
let project: string;
let db: Database.Database;
let session: SessionHooks;
const projectId = 'project';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hook-doc-'));
  project = join(root, 'my project');
  await mkdir(project);
  db = new Database(':memory:');
  db.exec('CREATE TABLE workspace_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  provideTestHostPorts({
    paths: { storage: () => root, userData: () => root },
    database: () => db,
    projects: {
      remoteOf: () => null,
      find: () => null,
      local: () => [{ id: projectId, name: 'demo', path: project }],
    },
  });
  session = new SessionHooks('chat', project, null, projectId, () => ({}));
});
afterEach(async () => {
  await session.end();
  db.close();
  await rm(root, { recursive: true, force: true });
});

function command(text: string) {
  return {
    type: 'command',
    command: process.execPath,
    args: ['-e', 'console.log(' + JSON.stringify(text) + ')'],
  };
}
function document(...handlers: object[]) {
  return JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: handlers }] } });
}

it('loads user rules and locally approved project entries in order, preserving trust only for unchanged definitions', async () => {
  await writeFile(join(root, 'hooks.json'), document(command('global')));
  const initial = await hookConfig(projectId);
  const configured = await updateHookConfig({
    projectId,
    revision: initial.revision,
    text: document(command('first'), command('second')),
  });
  await session.begin('one', false);
  expect(await session.submit('prompt', 'direct')).toContain('global');
  expect(hookHistory()).toHaveLength(1);
  const enabled = await updateHookConfig({
    projectId,
    revision: configured.revision,
    trust: { id: configured.entries[1]!.id, enabled: true },
  });
  session.finish();
  await session.begin('two', true);
  expect(await session.submit('prompt', 'direct')).toContain('global\nsecond');
  const reordered = await updateHookConfig({
    projectId,
    revision: enabled.revision,
    text: document(command('second'), command('first')),
  });
  expect(reordered.entries.map((entry) => entry.trusted)).toEqual([true, false]);
  await writeFile(initial.path, document(command('changed')));
  await expect(
    updateHookConfig({ projectId, revision: reordered.revision, text: initial.text }),
  ).rejects.toThrow('HOOK_CONFIG_CHANGED');
  session.finish();
  await session.begin('three', true);
  expect(await session.submit('prompt', 'direct')).not.toContain('changed');
  expect((await hookConfig(projectId)).entries[0]?.trusted).toBe(false);
});

it('revokes project access during a turn and distinguishes duplicate commands', async () => {
  const initial = await hookConfig(projectId);
  const configured = await updateHookConfig({
    projectId,
    revision: initial.revision,
    text: document(command('same'), command('same')),
  });
  const id = configured.entries[1]!.id;
  const enabled = await updateHookConfig({
    projectId,
    revision: configured.revision,
    trust: { id, enabled: true },
  });
  expect(enabled.entries.map((entry) => entry.trusted)).toEqual([false, true]);
  await session.begin('first', false);
  expect(await session.submit('hi', 'direct')).toContain('same');
  await updateHookConfig({ projectId, revision: enabled.revision, trust: { id, enabled: false } });
  expect(await session.submit('hi', 'steer')).toBe('');
});

it('diagnoses malformed siblings and refuses invalid replacement documents', async () => {
  const { path } = await hookConfig(null);
  const text = document({ type: 'unknown' }, command('ok'));
  await writeFile(path, text);
  const config = await hookConfig(null);
  expect(config.diagnostics).toHaveLength(1);
  await session.begin('turn', false);
  expect(await session.submit('hi', 'direct')).toContain('ok');
  await expect(
    updateHookConfig({ projectId: null, revision: config.revision, text: '{' }),
  ).rejects.toThrow('HOOK_INVALID_JSON');
  expect(await readFile(path, 'utf8')).toBe(text);
  await writeFile(path, 'x'.repeat(262145));
  await expect(hookConfig(null)).rejects.toThrow('HOOK_CONFIG_TOO_LARGE');
});

it('never follows an escaping config directory for reads or writes', async () => {
  const initial = await hookConfig(projectId);
  await symlink(root, join(project, '.nisyro'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(hookConfig(projectId)).rejects.toThrow('HOOK_CONFIG_OUTSIDE_SCOPE');
  await expect(
    updateHookConfig({ projectId, revision: initial.revision, text: document(command('x')) }),
  ).rejects.toThrow('HOOK_CONFIG_OUTSIDE_SCOPE');
  expect((await hookConfig(null)).entries).toHaveLength(0);
});

it('projects a bounded transcript and tool identity for an external handler, then cleans up', async () => {
  const file = join(root, 'seen.json');
  const script = [
    "const fs=require('node:fs')",
    "const input=JSON.parse(fs.readFileSync(0,'utf8'))",
    "const rows=fs.readFileSync(input.transcript_path,'utf8').trim().split('\\n').map(JSON.parse)",
    'fs.writeFileSync(process.argv[1],JSON.stringify({input,rows}))',
    "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',updatedInput:{file_path:input.tool_input.file_path,content:'new'}}}))",
  ].join(';');
  await writeFile(
    join(root, 'hooks.json'),
    JSON.stringify({
      format: 'claude',
      hooks: {
        PreToolUse: [
          {
            matcher: '^Write$',
            hooks: [{ type: 'command', command: process.execPath, args: ['-e', script, file] }],
          },
        ],
      },
    }),
  );
  const projected = new SessionHooks(
    'demo',
    project,
    null,
    projectId,
    () => ({}),
    undefined,
    () => ({
      current: {
        id: 'demo',
        cwd: project,
        messages: [{ role: 'user', content: 'hello', timestamp: 1 }],
      },
    }),
  );
  await projected.begin('one', false);
  const decision = await projected.emit('PreToolUse', {
    tool_name: 'write',
    tool_input: { path: 'foo', content: 'old' },
  });
  expect(decision.input).toEqual({ path: 'foo', content: 'new' });
  const seen = JSON.parse(await readFile(file, 'utf8'));
  expect(seen.input.tool_name).toBe('Write');
  expect(seen.rows[0].message.content[0].text).toBe('hello');
  await projected.end();
  await expect(readFile(seen.input.transcript_path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('edits a grouped entry without moving siblings or transferring trust to a duplicate', async () => {
  let config = await hookConfig(projectId);
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    text: document(command('one'), command('two'), command('one')),
  });
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    trust: { id: config.entries[2]!.id, enabled: true },
  });
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    edit: { type: 'delete', id: config.entries[0]!.id },
  });
  expect(config.entries.map((entry) => entry.trusted)).toEqual([false, true]);
  const entry = config.entries[0]!;
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    edit: { type: 'update', id: entry.id, definition: { ...entry.definition, matcher: 'steer' } },
  });
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    edit: { type: 'move', id: config.entries[1]!.id, direction: -1 },
  });
  expect(config.entries.map((entry) => [entry.matcher, entry.trusted])).toEqual([
    ['', true],
    ['steer', false],
  ]);
  const text = await readFile(config.path, 'utf8');
  await updateHookConfig({
    projectId,
    revision: config.revision,
    edit: { type: 'setScopeEnabled', enabled: false },
  });
  expect(await readFile(config.path, 'utf8')).toBe(text);
  await session.begin('turn', false);
  expect(await session.submit('check', 'direct')).toBe('');
});

it('retains trust on the same duplicate when an earlier duplicate is edited', async () => {
  let config = await hookConfig(projectId);
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    text: document(command('same'), command('same')),
  });
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    trust: { id: config.entries[1]!.id, enabled: true },
  });
  config = await updateHookConfig({
    projectId,
    revision: config.revision,
    edit: {
      type: 'update',
      id: config.entries[0]!.id,
      definition: { ...config.entries[0]!.definition, matcher: 'changed' },
    },
  });
  expect(config.entries.map(({ matcher, trusted }) => [matcher, trusted])).toEqual([
    ['changed', false],
    ['', true],
  ]);
});

it('locates invalid fields and repairs one handler without trusting the replacement', async () => {
  const config = await hookConfig(projectId);
  await mkdir(join(project, '.nisyro'));
  await writeFile(
    config.path,
    JSON.stringify(JSON.parse(document({ type: 'command', command: 7 }, command('ok'))), null, 2),
  );
  const bad = await hookConfig(projectId);
  expect(bad.problems).toHaveLength(1);
  expect(bad.problems[0]?.diagnostic).toMatch(/command.*\d+:\d+$/);
  const active = await updateHookConfig({
    projectId,
    revision: bad.revision,
    trust: { id: bad.entries[0]!.id, enabled: true },
  });
  const repaired = await updateHookConfig({
    projectId,
    revision: active.revision,
    edit: { type: 'repair', id: bad.problems[0]!.id, handler: JSON.stringify(command('ok')) },
  });
  expect(repaired.diagnostics).toEqual([]);
  expect(repaired.entries.map((rule) => rule.trusted)).toEqual([false, true]);
});

it('reactivates a single command in a paused scope and catches duplicate JSON properties', async () => {
  const config = await hookConfig(null);
  await writeFile(config.path, document(command('first'), command('second')));
  const created = await hookConfig(null);
  const paused = await updateHookConfig({
    projectId: null,
    revision: created.revision,
    edit: { type: 'setScopeEnabled', enabled: false },
  });
  const active = await updateHookConfig({
    projectId: null,
    revision: paused.revision,
    edit: { type: 'setEnabled', id: paused.entries[1]!.id, enabled: true },
  });
  expect(active.enabled).toBe(true);
  expect(active.entries.map((rule) => rule.enabled)).toEqual([false, true]);
  await expect(
    updateHookConfig({
      projectId: null,
      revision: active.revision,
      text: '{"hooks":{},"hooks":{}}',
    }),
  ).rejects.toThrow('HOOK_DUPLICATE_KEY');
});

it('reviews active commands and rebases separate edits without writing or transferring project trust', async () => {
  const original = await hookConfig(projectId);
  const draft = {
    projectId,
    revision: original.revision,
    base: original.text,
    text: document(command('new')),
  };
  const review = await reviewHookConfig(draft);
  expect(review.after).toMatchObject({ untrusted: 1, active: 0 });
  expect((await hookConfig(projectId)).exists).toBe(false);
  const external = await updateHookConfig({
    projectId,
    revision: original.revision,
    text: JSON.stringify({ hooks: { Stop: [{ hooks: [command('other')] }] } }),
  });
  const merged = await reviewHookConfig(draft);
  expect(merged.rebased).toBe(true);
  expect(merged.conflicts).toEqual([]);
  expect(merged.after.untrusted).toBe(2);
  expect(merged.changes.map((item) => item.kind)).toEqual(['added']);
  expect((await hookConfig(projectId)).revision).toBe(external.revision);
  await updateHookConfig({
    projectId,
    revision: external.revision,
    text: document(command('conflict')),
  });
  expect((await reviewHookConfig(draft)).conflicts).toEqual(['hooks.UserPromptSubmit']);
});

it('restores a prior command as an untrusted draft and refuses a stale history deletion', async () => {
  const original = await hookConfig(projectId);
  const first = await updateHookConfig({
    projectId,
    revision: original.revision,
    text: document(command('first')),
  });
  const trusted = await updateHookConfig({
    projectId,
    revision: first.revision,
    trust: { id: first.entries[0]!.id, enabled: true },
  });
  const next = await updateHookConfig({
    projectId,
    revision: trusted.revision,
    text: document(command('next')),
  });
  const history = hookVersions(projectId);
  const text = hookVersion({ projectId, revision: history.revision, id: history.entries[0]!.id });
  const proposed = await reviewHookConfig({
    projectId,
    text,
    base: next.text,
    revision: next.revision,
  });
  expect(proposed.after.untrusted).toBe(1);
  const restored = await updateHookConfig({
    projectId,
    text: proposed.text,
    revision: proposed.revision,
  });
  expect(restored.entries[0]?.trusted).toBe(false);
  expect(() => clearHookVersions({ projectId, revision: history.revision })).toThrow(
    'HOOK_HISTORY_CHANGED',
  );
  expect(
    clearHookVersions({ projectId, revision: hookVersions(projectId).revision }).entries,
  ).toEqual([]);
});
