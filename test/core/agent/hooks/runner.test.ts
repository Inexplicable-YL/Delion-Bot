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
