import { hookAudit } from '../../../../src/core/agent/hooks/audit';
import { previewHook } from '../../../../src/core/agent/hooks/preview';
import { replaceHookSettings } from '../../../../src/core/agent/hooks/preferences';
import { policyOwner } from '../../../../src/core/agent/hooks/permission-updates';
import { hookSettings } from '../../../../src/core/agent/hooks/settings';
import { hookAccess, revokeHookAccess } from '../../../../src/core/agent/hooks/access';
import {
  permissionPathMatches,
  permissionRuleMatches,
} from '../../../../src/core/agent/hooks/permission-pattern';
import { claudeResponse } from '../../../../src/core/agent/hooks/tool-response';
import { readFile } from 'node:fs/promises';
import { HookToolLifecycle } from '../../../../src/core/agent/hooks/tool-lifecycle';
import { HookRewrite, hookApproval } from '../../../../src/core/agent/hooks/permissions';
import { projectTool } from '../../../../src/core/agent/hooks/tool-input';
import { evaluateCondition } from '../../../../src/core/agent/hooks/matching';
import { HookArtifacts } from '../../../../src/core/agent/hooks/artifacts';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { provideTestHostPorts } from '../../host-mock';
import { hookHistory, SessionHooks } from '../../../../src/core/agent/hooks/runner';
import { hostPorts } from '../../../../src/core/ports';
import { hookSettingsSchema, type HookRule } from '../../../../src/core/protocol/hook-preferences';

let db: Database.Database;
let session: SessionHooks;
function configure(...rules: Partial<HookRule>[]) {
  const settings = hookSettingsSchema.parse({
    enabled: true,
    rules: rules.map((rule) => ({
      id: randomUUID(),
      name: 'check',
      enabled: true,
      event: 'PreToolUse',
      matcher: 'bash|edit',
      condition: '',
      directory: '',
      action: 'command',
      value: process.execPath,
      shell: 'exec',
      args: [],
      timeout: 5,
      onError: 'skip',
      ...rule,
    })),
  });
  db.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('agent-hooks',?)").run(
    JSON.stringify(settings),
  );
}
beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  provideTestHostPorts({ database: () => db });
  session = new SessionHooks('chat', process.cwd(), null, null, () => ({}));
});
afterEach(() => db.close());

it('matches chats and projects by session identity even in the same directory', async () => {
  const first = new SessionHooks('one', process.cwd(), null, 'alpha', () => ({}));
  const second = new SessionHooks('two', process.cwd(), null, 'beta', () => ({}));
  configure(
    { action: 'context', value: 'all' },
    { action: 'context', scope: 'chat', value: 'chat only' },
    { action: 'context', scope: 'project', projectId: 'alpha', value: 'alpha only' },
    {
      action: 'context',
      scope: 'project',
      projectId: 'beta',
      directory: process.execPath,
      value: 'filtered',
    },
    {
      event: 'UserPromptSubmit',
      action: 'block',
      scope: 'project',
      projectId: 'alpha',
      matcher: '',
      value: 'blocked',
    },
  );
  const tool = { tool_name: 'bash' };
  expect((await session.emit('PreToolUse', tool)).context).toBe('all\nchat only');
  expect((await first.emit('PreToolUse', tool)).context).toBe('all\nalpha only');
  expect((await second.emit('PreToolUse', tool)).context).toBe('all');
  expect(session.handlesInput()).toBe(false);
  expect(first.handlesInput()).toBe(true);
  expect(second.handlesInput()).toBe(false);
});

it('passes the event over stdin, applies rewritten arguments to later rules and stops on denial', async () => {
  configure(
    {
      args: [
        '-e',
        `const event=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    console.log(JSON.stringify({systemMessage:event.session_id,hookSpecificOutput:{hookEventName:event.hook_event_name,updatedInput:{command:event.tool_input.command+' --dry-run'}}}))`,
      ],
    },
    { action: 'block', condition: 'git * --dry-run', value: 'blocked' },
    { action: 'notice', value: 'later' },
  );
  const result = await session.emit('PreToolUse', {
    tool_name: 'bash',
    tool_input: { command: 'git status' },
  });
  expect(result.block).toBe('blocked');
  expect(hostPorts().notifier.show).toHaveBeenCalledWith('check', 'chat');
  expect(hookHistory().map((run) => run.status)).toEqual(['blocked', 'ok']);
});

it('uses updated settings in a live session and isolates user notices from model context', async () => {
  configure(
    { event: 'SessionStart', matcher: 'startup', action: 'context', value: 'initial' },
    { event: 'UserPromptSubmit', matcher: '*', action: 'notice', value: 'display only' },
    {
      event: 'UserPromptSubmit',
      matcher: '*',
      action: 'block',
      directory: process.cwd() + '/other',
    },
  );
  await session.begin('turn', false);
  expect(session.takeContext()).toBe('initial');
  expect(await session.submit('prompt', 'direct')).toBe('');
  configure({ event: 'UserPromptSubmit', matcher: 'steer', action: 'block', value: 'denied' });
  await expect(session.submit('prompt', 'steer')).rejects.toThrow('denied');
  expect(session.takeContext()).toBe('');
});

it('distinguishes timeout, invalid output and explicit rejection and honors failure policy', async () => {
  configure(
    { args: ['-e', `console.log('{')`] },
    { args: ['-e', `setInterval(()=>{},5000)`], timeout: 1, onError: 'block' },
  );
  const result = await session.emit('PreToolUse', { tool_name: 'bash' });
  expect(result.block).toBeTruthy();
  expect(hookHistory().map((run) => run.status)).toEqual(['timeout', 'error']);
  configure({ args: ['-e', `console.error('stop');process.exitCode=2`] });
  expect((await session.emit('PreToolUse', { tool_name: 'bash' })).block).toBe('stop');
});
it('lets an explicit stop override an earlier request to continue', async () => {
  configure(
    {
      event: 'Stop',
      matcher: '',
      args: ['-e', `console.log(JSON.stringify({continuePrompt:'inspect'}))`],
    },
    {
      event: 'Stop',
      matcher: '',
      args: ['-e', `console.log(JSON.stringify({continue:false,stopReason:'done'}))`],
    },
  );
  const verdict = await session.emit('Stop');
  expect(verdict.halt).toBe(true);
  expect(verdict.followUp).toBeUndefined();
});

function answer(value: unknown) {
  return ['-e', 'console.log(JSON.stringify(' + JSON.stringify(value) + '))'];
}

it('merges continuation requests, feeds back failed tools and honors explicit deferral', async () => {
  configure(
    {
      event: 'Stop',
      matcher: '',
      args: answer({
        decision: 'block',
        reason: 'check',
        hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'lint' },
      }),
    },
    { event: 'Stop', matcher: '', action: 'context', value: 'build' },
    {
      event: 'PostToolUseFailure',
      args: ['-e', "console.error('retry later');process.exitCode=2"],
    },
    {
      event: 'PreToolUse',
      args: answer({ permissionDecision: 'defer', permissionDecisionReason: 'wait' }),
    },
  );
  expect((await session.emit('Stop')).followUp).toBe('check\nlint\nbuild');
  const tool = { tool_name: 'command', tool_input: { command: 'git status' } };
  expect((await session.emit('PostToolUseFailure', tool)).context).toBe('retry later');
  expect(await session.emit('PreToolUse', tool)).toMatchObject({ defer: 'wait', block: 'wait' });
});

it('keeps post-compaction context and fires a compact start only once', async () => {
  configure(
    { event: 'PostCompact', matcher: 'auto', action: 'context', value: 'summary' },
    { event: 'SessionStart', matcher: 'compact', action: 'context', value: 'resume' },
  );
  await session.begin('one', false);
  await session.afterCompact('threshold', 'short');
  expect(session.takeContext()).toBe('summary\nresume');
  session.finish();
  await session.begin('two', true);
  expect(session.takeContext()).toBe('');
  await session.end();
});

it('round trips file edits and rejects patches that introduce extra files', () => {
  const args = { path: 'a.ts', oldText: 'one\ntwo', newText: 'two\nthree' };
  const tool = projectTool('edit', args, 'codex', process.cwd());
  expect(tool.name).toBe('apply_patch');
  const command = String(tool.input.command);
  expect(tool.restore({ command })).toEqual(args);
  expect(tool.restore({ command: command.replace('+three', '+four') })).toEqual({
    ...args,
    newText: 'two\nfour',
  });
  expect(() =>
    tool.restore({
      command: command.replace('*** End Patch', '*** Add File: b.ts\n+other\n*** End Patch'),
    }),
  ).toThrow();
  const claude = projectTool('edit', args, 'claude', process.cwd());
  expect(
    claude.restore({
      file_path: String(claude.input.file_path),
      old_string: 'one',
      new_string: 'two',
    }),
  ).toEqual({ ...args, oldText: 'one', newText: 'two' });
});

it('rechecks rewritten commands and scopes approval grants to an explicitly authorized rule', async () => {
  configure(
    {
      event: 'PermissionRequest',
      allowApproval: true,
      condition: 'git status',
      args: answer({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: {
            behavior: 'allow',
            updatedInput: { command: 'git diff' },
          },
        },
      }),
    },
    {
      event: 'PermissionRequest',
      allowApproval: true,
      condition: 'git diff',
      args: answer({
        decision: {
          behavior: 'allow',
          updatedPermissions: [
            {
              type: 'addRules',
              behavior: 'deny',
              destination: 'session',
              rules: [{ toolName: 'Bash', ruleContent: 'git push:*' }],
            },
          ],
        },
      }),
    },
  );
  const runner = new HookToolLifecycle(session);
  const input = { command: 'git status' };
  await runner.before({ toolName: 'command', toolCallId: 't', input }, () => ({
    name: 'command',
    description: '',
    exposure: 'direct',
    sourceInfo: { path: 'command', source: 'builtin', scope: 'user', origin: 'top-level' },
    parameters: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  }));
  const changes: string[] = [];
  const request = {
    kind: 'command' as const,
    session: 'chat',
    signal: session.signal,
    command: 'git status',
    sandbox: 'workspace-write' as const,
    shell: 'bash',
    cwd: process.cwd(),
    background: false,
    grant: { keys: ['git'], label: 'git' },
  };
  const approval = await runner.execute(
    't',
    () => hookApproval({ ...request, command: input.command }, session, true),
    async (args) => {
      changes.push(String(args.command));
      return undefined;
    },
  );
  expect(approval).toEqual({ approved: true });
  expect(changes).toEqual(['git diff']);
  expect(hookAudit({ permission: 'granted' }).summary.approvals).toBe(1);
  expect(hookAudit({ toolUseId: 't' }).summary.rewrites).toBe(1);
  expect(
    await hookApproval({ ...request, command: 'git push origin' }, session, true),
  ).toMatchObject({ approved: false });
  expect(
    await hookApproval({ ...request, command: 'git diff', reason: 'protected' }, session, true),
  ).toBeUndefined();
  expect(hookAudit({ permission: 'protected' }).summary.protected).toBe(1);
  configure();
  expect(
    await hookApproval({ ...request, command: 'git push origin' }, session, true),
  ).toBeUndefined();
});

it('keeps automatic permission scoped to an eligible single command in a POSIX shell', async () => {
  configure({
    event: 'PermissionRequest',
    matcher: 'Bash',
    allowApproval: true,
    args: answer({ decision: 'allow' }),
  });
  const request = {
    kind: 'command' as const,
    session: 'chat',
    cwd: process.cwd(),
    shell: 'sh',
    background: false,
    sandbox: 'workspace-write' as const,
    signal: session.signal,
    grant: { keys: ['git'], label: 'git' },
  };
  expect(await hookApproval({ ...request, command: 'git status' }, session, false)).toEqual({
    approved: true,
  });
  expect(
    await hookApproval({ ...request, command: 'git status && git push' }, session, false),
  ).toBeUndefined();
});

it('requires a matching command before running a push hook on ambiguous shell input', () => {
  const check = (command: string, shell: 'cmd' | 'bash' | 'powershell') =>
    evaluateCondition(
      { matcher: 'command', condition: 'git push*' },
      { tool_name: 'command', tool_input: { command }, shell },
      'command',
      process.cwd(),
    );
  expect(check('rg --glob "!*.test.ts" needle', 'cmd').matched).toBe(false);
  expect(check('rg --glob "!*.test.ts" needle', 'bash').matched).toBe(false);
  expect(check('echo "$HOME" >> log', 'bash').matched).toBe(false);
  expect(check('Write-Output $env:PATH', 'powershell').matched).toBe(false);
  expect(check('git status && git push origin %BRANCH%', 'cmd')).toMatchObject({
    matched: true,
    approvable: false,
  });
  expect(check('echo "$(git push origin $BRANCH)"', 'bash')).toMatchObject({
    matched: true,
    approvable: false,
  });
});

it('only asks for a push command that actually matches', async () => {
  configure({ matcher: 'command', condition: 'git push*', action: 'ask', value: 'Confirm push' });
  const command = (value: string) => ({
    tool_name: 'command',
    tool_input: { command: value },
    shell: 'cmd' as const,
  });
  expect(await session.emit('PreToolUse', command('rg --glob "!*.test.ts" needle'))).toEqual({});
  expect(await session.emit('PreToolUse', command('echo %PATH% >> log'))).toEqual({});
  expect(await session.emit('PreToolUse', command('git push origin'))).toMatchObject({
    ask: 'Confirm push',
  });
  expect(await session.emit('PreToolUse', command('git push origin %BRANCH%'))).toMatchObject({
    ask: 'Confirm push',
  });
});

it('matches tool aliases, command prefixes and embedded commands without widening unrelated targets', () => {
  const pattern = { matcher: 'Bash,Read', condition: 'git push:*' };
  function check(command: string, tool = 'command') {
    return evaluateCondition(
      pattern,
      { tool_name: tool, tool_input: { command }, shell: 'bash' },
      tool,
      process.cwd(),
    );
  }
  expect(
    evaluateCondition(
      { matcher: 'Bash', condition: '' },
      { tool_name: 'command', tool_input: { command: 'git status && git push' }, shell: 'bash' },
      'command',
      process.cwd(),
    ),
  ).toMatchObject({ matched: true, approvable: false });
  expect(check('cd src && CI=1 git push origin')).toMatchObject({
    matched: true,
    approvable: false,
  });
  expect(check('git pushes').matched).toBe(false);
  expect(check('git push', 'web_fetch').matched).toBe(false);
  expect(check('git push origin')).toMatchObject({ matched: true, approvable: true });
  expect(check('git push && echo other').approvable).toBe(false);
  expect(check('echo "$(git push)"')).toMatchObject({ matched: true, approvable: false });
  expect(check("echo 'git push'").matched).toBe(false);
});

it('spills oversized output under a token budget and cleans up on close', async () => {
  const artifacts = new HookArtifacts('artifacts');
  const text = 'hello 世界'.repeat(1000);
  const preview = await artifacts.bound(text, 256);
  const path = preview.split('Full hook output: ')[1]!;
  expect(await readFile(path, 'utf8')).toBe(text);
  expect(preview.length).toBeLessThan(text.length);
  await artifacts.close();
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('simulates a compatible rewrite without dispatching a command, notices or an approval', async () => {
  configure({ format: 'claude', matcher: 'Write', allowApproval: true });
  const rule = hookSettings().rules[0]!;
  const result = await previewHook({
    rule,
    target: 'write',
    input: 'a.txt',
    response: '',
    output: {
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { file_path: 'b.txt', content: 'updated' },
        },
      }),
    },
  });
  expect(result.match.matched).toBe(true);
  expect(JSON.parse(result.stdin)).toMatchObject({
    tool_name: 'Write',
    hook_event_name: 'PreToolUse',
  });
  expect(JSON.parse(result.verdict!)).toMatchObject({
    input: { path: 'b.txt', content: 'updated' },
  });
  expect(hookHistory()).toEqual([]);
});

it('keeps valid hook history when stored records are damaged', async () => {
  configure({ action: 'context', value: 'kept' });
  await session.emit('PreToolUse', { tool_name: 'bash' });
  const stored = db.prepare("SELECT value FROM workspace_settings WHERE key='agent-hook-history'");
  const write = (value: string) =>
    db.prepare("UPDATE workspace_settings SET value=? WHERE key='agent-hook-history'").run(value);
  const { value } = stored.get() as { value: string };
  write(JSON.stringify([{ damaged: true }, ...(JSON.parse(value) as unknown[])]));
  expect(hookHistory()).toHaveLength(1);
  expect(JSON.parse((stored.get() as { value: string }).value)).toEqual(JSON.parse(value));
  write('[{"id":');
  expect(hookHistory()).toEqual([]);
  await session.emit('PreToolUse', { tool_name: 'bash' });
  expect(hookHistory()).toHaveLength(1);
});

it('retains audit phases and correlations without storing raw command payloads', async () => {
  configure(
    { args: answer({ suppressOutput: true, systemMessage: 'hidden' }) },
    { action: 'context', value: 'secret' },
  );
  await session.emit('PreToolUse', {
    tool_name: 'command',
    tool_input: { command: 'private data' },
    tool_use_id: 'tool',
  });
  const page = hookAudit({ toolUseId: 'tool', limit: 1 });
  expect(page.summary.total).toBe(2);
  const next = hookAudit({ cursor: page.cursor, eventId: page.runs[0]!.trace!.eventId });
  expect(next.runs).toHaveLength(1);
  expect(next.runs[0]!.trace).toMatchObject({
    stage: 'complete',
    suppressed: true,
    effects: ['notice'],
  });
  expect(next.runs[0]!.trace!.inputBytes).toBeGreaterThan(0);
  expect(JSON.stringify([page, next])).not.toMatch(/private data|hidden|secret/);
});

it('revokes session and persisted updates even if the same hook is reenabled', () => {
  configure({ event: 'PermissionRequest', allowApproval: true });
  const settings = hookSettings();
  const rule = settings.rules[0]!;
  const input = { tool_name: 'command', tool_input: { command: 'git status' } };
  session.updatePermissions([
    {
      owner: policyOwner(rule),
      changes: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'userSettings',
          rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
        },
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
        },
      ],
    },
  ]);
  expect(session.permissionPolicy(input)).toBe('allow');
  replaceHookSettings({ ...settings, rules: [{ ...rule, enabled: false }] });
  replaceHookSettings(settings);
  expect(session.permissionPolicy(input)).toBeUndefined();
});

it('limits remembered permissions to the requested path depth and host', () => {
  expect(permissionPathMatches('src/*.ts', 'src/main.ts', process.cwd())).toBe(true);
  expect(permissionPathMatches('src/*.ts', 'src/inner/test.ts', process.cwd())).toBe(false);
  expect(permissionPathMatches('src/**/*.ts', 'src/inner/test.ts', process.cwd())).toBe(true);
  expect(permissionPathMatches('**/*.ts', '../outside.ts', process.cwd())).toBe(false);
  const matches = (url: string) =>
    permissionRuleMatches(
      { toolName: 'WebFetch', ruleContent: 'domain:*.example.org' },
      { tool_name: 'web_fetch', tool_input: { url } },
      process.cwd(),
      true,
    );
  expect(matches('https://a.example.org/page')).toBe(true);
  expect(matches('https://a.example.org.other.com')).toBe(false);
});

it.each([
  [{}, 'general-purpose'],
  [{ readOnly: true }, 'Explore'],
  [{ agent: 'worker', readOnly: true }, 'general-purpose'],
  [{ agent: 'explore' }, 'Explore'],
  [{ agent: 'verifier' }, 'verifier'],
])('names the delegated subagent type in hook input and rules: %j', (options, name) => {
  const args = { prompt: 'inspect', ...options };
  const projected = projectTool('task', args, 'claude', process.cwd());
  expect(projected.input).toEqual({ prompt: 'inspect', subagent_type: name });
  expect(projected.restore({ ...projected.input, prompt: 'changed' })).toEqual({
    ...args,
    prompt: 'changed',
  });
  const allowed = ['general-purpose', 'Explore', 'verifier'].filter((ruleContent) =>
    permissionRuleMatches(
      { toolName: 'Agent', ruleContent },
      { tool_name: 'task', tool_input: args },
      process.cwd(),
      true,
    ),
  );
  expect(allowed).toEqual([name]);
});

it('resolves resumed task hooks from the stored subagent type', () => {
  db.prepare(
    "INSERT OR REPLACE INTO workspace_settings VALUES ('session-agent:child','explore')",
  ).run();
  const args = { prompt: 'follow up', taskId: 'child' };
  const projected = projectTool('task', args, 'claude', process.cwd());
  expect(projected.input).toMatchObject({ subagent_type: 'Explore', resume: 'child' });
  expect(
    permissionRuleMatches(
      { toolName: 'Agent', ruleContent: 'Explore' },
      { tool_name: 'task', tool_input: args },
      process.cwd(),
      true,
    ),
  ).toBe(true);
});

it('reports rewritten hook arguments before rechecking them', async () => {
  configure();
  const runner = new HookToolLifecycle(session);
  const order: string[] = [];
  const input = { command: 'git status' };
  await runner.before({ toolName: 'command', toolCallId: 't', input }, () => ({
    name: 'command',
    description: '',
    exposure: 'direct',
    sourceInfo: { path: 'command', source: 'builtin', scope: 'user', origin: 'top-level' },
    parameters: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  }));
  await expect(
    runner.execute(
      't',
      async () => {
        throw new HookRewrite({ command: 'git diff' });
      },
      async (args) => {
        order.push(String(args.command));
        return 'blocked rewritten';
      },
      (args) => order.push('sync:' + String(args.command)),
    ),
  ).rejects.toThrow('blocked rewritten');
  expect(order).toEqual(['sync:git diff', 'git diff']);
});

it('reviews and revokes a specific destination with a revision check', () => {
  configure({ event: 'PermissionRequest', allowApproval: true });
  const rule = hookSettings().rules[0]!;
  const owner = policyOwner(rule);
  const grant = {
    type: 'addRules' as const,
    behavior: 'allow' as const,
    rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
  };
  session.updatePermissions([{ owner, changes: [{ ...grant, destination: 'userSettings' }] }]);
  const initial = hookAccess({ ruleId: rule.id });
  session.updatePermissions([{ owner, changes: [{ ...grant, destination: 'localSettings' }] }]);
  const request = {
    ruleId: rule.id,
    record: initial.entries[0]!.record,
    revision: initial.revision,
  };
  expect(() => revokeHookAccess(request)).toThrow('HOOK_POLICY_CHANGED');
  const current = hookAccess({ ruleId: rule.id });
  const next = revokeHookAccess({ ...request, revision: current.revision });
  expect(next.entries.map((item) => item.author.destination)).toEqual(['localSettings']);
});

it('rolls back a rejected prompt and retries start, then defers automatic compaction only once', async () => {
  configure(
    { event: 'SessionStart', matcher: '', action: 'context', value: 'start' },
    {
      event: 'UserPromptSubmit',
      action: 'block',
      matcher: '',
      condition: 'blocked',
      value: 'reject',
    },
    { event: 'PreCompact', matcher: '', args: answer({ decision: 'defer', reason: 'later' }) },
  );
  const admission = session.reserveTurn();
  await session.begin('blocked', false);
  await expect(session.submit('blocked', 'direct')).rejects.toThrow('reject');
  await session.rollbackTurn();
  session.releaseTurn();
  await admission;
  expect(session.takeContext()).toBe('');
  await session.begin('next', false);
  expect(session.takeContext()).toBe('start');
  expect((await session.beforeCompact('threshold', undefined, session.signal)).block).toBe('later');
  expect(
    (await session.beforeCompact('threshold', undefined, session.signal)).block,
  ).toBeUndefined();
  await session.afterCompact('threshold', 'summary');
  expect((await session.beforeCompact('manual', undefined, session.signal)).block).toBe('later');
  configure({ event: 'PreCompact', matcher: '', action: 'block', value: 'reject' });
  for (let index = 0; index < 2; index++)
    expect((await session.beforeCompact('threshold', undefined, session.signal)).block).toBe(
      'reject',
    );
  await session.end();
});

it('preserves paged search results and nested tool responses in the compatible view', () => {
  const input = {
    session_id: 's',
    project_id: null,
    parent_session_id: null,
    cwd: process.cwd(),
    hook_event_name: 'PostToolUse' as const,
  };
  const response = claudeResponse({
    ...input,
    tool_name: 'grep',
    tool_response: JSON.stringify({
      view: 'regions',
      files: [{ path: 'a.ts', regions: [{ start: 1, lines: ['a', 'b'], hits: [2] }] }],
      limited: true,
      next: { offset: 2 },
    }),
  });
  expect(response).toMatchObject({
    mode: 'content',
    numFiles: 1,
    numLines: 2,
    numMatches: 1,
    nextOffset: 2,
    truncated: true,
    content: 'a.ts-1-a\na.ts:2:b',
  });
  const edits = [
    { oldText: 'a', newText: 'b' },
    { oldText: 'c', newText: 'd' },
  ];
  const batch = projectTool('edit', { path: 'a.ts', edits }, 'claude', process.cwd());
  expect(batch.name).toBe('MultiEdit');
  expect(
    batch.restore({
      file_path: 'b.ts',
      edits: edits.map((item) => ({ old_string: item.oldText, new_string: item.newText })),
    }),
  ).toEqual({ path: 'b.ts', edits });
});

it('sends recoverable UTF-8 output excerpts and turn statistics to a real handler', async () => {
  configure({
    event: 'PostToolUse',
    matcher: 'read',
    args: [
      '-e',
      "const e=JSON.parse(require('node:fs').readFileSync(0,'utf8'));const body=e.tool_response[0].text;console.log(JSON.stringify({additionalContext:JSON.stringify({turn:e.turn,omitted:e.input_omissions,valid:body.startsWith('start') && body.endsWith('end') && !body.includes('�')})}))",
    ],
  });
  await session.begin('first', false);
  await session.emit('TurnFailed', { status: 'failed' });
  session.finish();
  await session.begin('next', true);
  await session.submit('read this', 'direct');
  const tool = { tool_name: 'read', tool_use_id: 'id', tool_input: { path: 'a' } };
  await session.emit('PreToolUse', tool);
  const text = 'start' + '中文'.repeat(400000) + 'end';
  const reply = await session.emit('PostToolUse', {
    ...tool,
    tool_response: [{ type: 'text', text }],
  });
  expect(JSON.parse(reply.context!)).toMatchObject({
    turn: { ordinal: 2, tool_calls: 1, previous: { status: 'failed' } },
    omitted: [{ original_bytes: Buffer.byteLength(text) }],
    valid: true,
  });
  expect(hookAudit({ truncated: true }).summary.total).toBe(1);
  await session.end();
});

it('attributes a later rejection to the blocking rule rather than an earlier approval suggestion', async () => {
  configure(
    { event: 'PermissionRequest', allowApproval: true, args: answer({ decision: 'allow' }) },
    { event: 'PermissionRequest', action: 'block', value: 'Denied' },
  );
  const decision = await hookApproval(
    {
      kind: 'command',
      session: 'chat',
      command: 'git diff',
      cwd: process.cwd(),
      shell: 'bash',
      background: false,
      sandbox: 'workspace-write',
      signal: session.signal,
      grant: { keys: ['key'], label: 'git' },
    },
    session,
    true,
  );
  expect(decision?.approved).toBe(false);
  const rejected = hookAudit({ permission: 'rejected' });
  expect(rejected.runs[0]?.trace?.effects).toContain('block');
  expect(hookAudit({ permission: 'superseded' }).runs[0]?.trace?.permission?.relatedRun).toBe(
    rejected.runs[0]?.trace?.id,
  );
  expect(hookAudit({}).summary).toMatchObject({ approvals: 0, suggestions: 1 });
});
