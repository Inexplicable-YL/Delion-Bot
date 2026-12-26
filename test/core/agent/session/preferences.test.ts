import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { provideTestHostPorts } from '../../host-mock';
import {
  inspectPreferences,
  sessionPreferences,
  saveSessionPreferences,
  userPreferences,
  runtimePreferences,
} from '../../../../src/core/agent/session/preferences';
import { commandEnvironment } from '../../../../src/core/agent/session/command-environment';
import { defaultSessionPreferences } from '../../../../src/core/protocol/session-preferences';
import { StreamWatchdog } from '../../../../src/core/agent/stream/stream-watchdog';

let root: string;
let user: string;
let project: string;
let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  root = mkdtempSync(join(tmpdir(), 'nisyro-preferences-'));
  project = join(root, 'project');
  mkdirSync(project);
  user = join(root, 'settings.json');
  provideTestHostPorts({
    paths: { userData: () => root },
    database: () => db as never,
    projects: {
      find: () => null,
      local: () => [{ id: 'p', name: 'Project', path: project }],
      remoteOf: () => null,
    },
  });
  vi.stubEnv('NISYRO_CONFIG_FILE', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(root, { recursive: true, force: true });
});
function file(scope: 'user' | 'project' | 'local') {
  return inspectPreferences('p').files.find((item) => item.scope === scope)!;
}
function update(
  scope: 'user' | 'project' | 'local',
  change: { text: string } | { trust: boolean },
) {
  const path = file(scope).path;
  if ('text' in change) {
    if (scope !== 'user') mkdirSync(join(project, '.nisyro'), { recursive: true });
    writeFileSync(path, change.text);
    return;
  }
  const prefs = JSON.parse(readFileSync(user, 'utf8').replace(/^\uFEFF/, ''));
  prefs.trustedProjects ??= {};
  prefs.trustedProjects[project] ??= {};
  if (change.trust)
    prefs.trustedProjects[project][scope] = createHash('sha256')
      .update(readFileSync(path))
      .digest('hex');
  else delete prefs.trustedProjects[project][scope];
  writeFileSync(user, JSON.stringify(prefs));
}
it('applies each layer per field and does not persist overrides through unrelated UI changes', () => {
  expect(sessionPreferences()).toEqual(defaultSessionPreferences);
  saveSessionPreferences({ retries: 1, generateTitle: false });
  writeFileSync(user, '\ufeff{"session":{"retries":2}}');
  expect(sessionPreferences().retries).toBe(2);
  expect(() => saveSessionPreferences({ retries: 4 })).toThrow('session.retries');
  update('project', { text: '{"session":{"retries":4,"reviewRules":"Check diffs"}}' });
  expect(sessionPreferences('p').retries).toBe(2);
  update('project', { trust: true });
  expect(sessionPreferences('p').retries).toBe(4);
  update('local', { text: '{"session":{"retries":5}}' });
  update('local', { trust: true });
  expect(sessionPreferences('p')).toMatchObject({
    retries: 5,
    reviewRules: 'Check diffs',
    generateTitle: false,
  });
  expect(sessionPreferences('other').retries).toBe(2);
  vi.stubEnv('NISYRO_SESSION_RETRIES', '0');
  vi.stubEnv('NISYRO_SESSION_GENERATE_TITLE', 'true');
  const snapshot = inspectPreferences('p');
  expect(snapshot.fields.find((field) => field.key === 'retries')).toMatchObject({
    source: 'environment',
    value: '0',
  });
  expect(sessionPreferences('p')).toMatchObject({ retries: 0, generateTitle: true });
  saveSessionPreferences({ shell: 'cmd' });
  vi.unstubAllEnvs();

  update('local', { trust: false });
  expect(sessionPreferences('p').retries).toBe(4);
  writeFileSync(file('project').path, '{"session":{"retries":3}}');
  expect(sessionPreferences('p').retries).toBe(2);
  rmSync(user);
  expect(sessionPreferences()).toMatchObject({ retries: 1, generateTitle: false, shell: 'cmd' });
});
it('keeps valid siblings and reports invalid settings without echoing environment values', () => {
  writeFileSync(
    user,
    '{"session":{"retries":5,"permission":"full","foo":1},"__proto__":{},"environment":{"PATH":"danger","OK":"1"}}',
  );
  vi.stubEnv('NISYRO_SESSION_RETRIES', 'not-a-number');
  vi.stubEnv('NISYRO_SESSION_DEFAULT_MODEL', '{"providerId":"test","model":"fast"}');
  vi.stubEnv('NISYRO_KEY_WORK', 'private');
  expect(sessionPreferences()).toMatchObject({
    retries: 5,
    permission: 'auto-approval',
    defaultModel: { model: 'fast' },
  });
  const inspection = inspectPreferences(null);
  expect(JSON.stringify(inspection)).not.toContain('private');
  expect(inspection.issues).toContainEqual({ field: 'NISYRO_SESSION_RETRIES', reason: 'invalid' });
  expect(file('user').issues.map((item) => item.field)).toEqual(
    expect.arrayContaining(['session.permission', 'session.foo', '__proto__', 'environment.PATH']),
  );
  expect(userPreferences().environment).toEqual({ OK: '1' });
  writeFileSync(user, '{"version":9,"session":{"retries":2}}');
  expect(sessionPreferences().retries).toBe(defaultSessionPreferences.retries);
  expect(file('user').issues[0]?.reason).toBe('version');
});
it('rejects restricted project keys even with matching file approval', () => {
  writeFileSync(user, '{"version":1}');
  update('project', {
    text: '{"session":{"permission":"auto-approval","retries":1},"environment":{"TEST":"1"}}',
  });
  update('project', { trust: true });
  expect(file('project').issues.map((issue) => issue.field)).toEqual(
    expect.arrayContaining(['session.permission', 'environment']),
  );
  expect(file('project').active).toBe(false);
  expect(sessionPreferences('p').retries).toBe(defaultSessionPreferences.retries);
  expect(readdirSync(root)).toEqual(['project', 'settings.json']);
  writeFileSync(user, 'broken');
  expect(file('user').issues[0]?.reason).toBe('syntax');
  update('user', { text: '{}' });
  expect(file('user').issues).toEqual([]);
});
it('rejects linked project directories and oversized or malformed user files', () => {
  symlinkSync(root, join(project, '.nisyro'), 'junction');
  expect(file('project').error).toBe('invalidPath');
  writeFileSync(user, Buffer.from([0xff]));
  expect(file('user').error).toBe('unreadable');
  writeFileSync(user, Buffer.alloc(262145));
  expect(file('user').error).toBe('tooLarge');
  vi.stubEnv('NISYRO_CONFIG_FILE', 'relative.json');
  expect(file('user').error).toBe('invalidPath');
});
it('resolves a custom path and removes private and explicitly unset variables without mutating the parent', () => {
  vi.stubEnv('NISYRO_CONFIG_FILE', join(root, 'custom.json'));
  update('user', {
    text: JSON.stringify({
      environment: { CUSTOM: 'set', OLD: null },
      timeouts: { requestMs: 7777 },
      reminders: { secretNames: ['NAME'] },
    }),
  });
  const parent = {
    PATH: 'system',
    OLD: 'value',
    NISYRO_KEY_TOOL: 'private',
    ELECTRON_RUN_AS_NODE: '1',
    service_token: 'secret',
  };
  expect(commandEnvironment(parent)).toEqual({ PATH: 'system', CUSTOM: 'set' });
  expect(parent.OLD).toBe('value');
  expect(userPreferences().reminders?.secretNames).toEqual(['NAME']);
  const timeout = () => new StreamWatchdog({ id: 'local' } as never, undefined, vi.fn()).requestMs;
  expect(timeout()).toBe(7777);
  vi.stubEnv('NISYRO_LLM_REQUEST_TIMEOUT_MS', '9000');
  expect(timeout()).toBe(9000);
  update('user', {
    text: JSON.stringify({
      modelTimeouts: { local: { requestMs: 12000 } },
      reminders: { secretNames: ['LOCAL'] },
    }),
  });
  expect(timeout()).toBe(12000);
  vi.stubEnv('NISYRO_LLM_MODEL_TIMEOUTS', '{"local":{"requestMs":13000}}');
  vi.stubEnv('NISYRO_SYSTEM_REMINDERS', 'malformed');
  expect(timeout()).toBe(13000);
  expect(runtimePreferences().reminders.secretNames).toEqual(['LOCAL']);
  expect(inspectPreferences(null).issues).toContainEqual({
    field: 'NISYRO_SYSTEM_REMINDERS',
    reason: 'syntax',
  });
});
