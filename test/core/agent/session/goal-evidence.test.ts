import { expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { taskOutputResult } from '../../../../src/core/agent/task-output';
import { recallOutput } from '../../../../src/core/agent/session/result-history';
import { goalEvidence } from '../../../../src/core/agent/session/goal-evidence';

const goal = {
  objective: 'prepare deliverables',
  status: 'active' as const,
  rounds: 2,
  maxRounds: 10,
};
const marker = { type: 'custom', customType: 'delion-goal', data: goal };
const result = (id: string, name: string, isError: boolean) => ({
  type: 'message',
  message: {
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    isError,
    content: [{ type: 'text', text: 'private output' }],
  },
});

it('isolates the active goal and distinguishes nested effects from a failed parent program', () => {
  const parent = result('program', 'run_code', true);
  const branch = [
    result('prior', 'read', false),
    { ...marker, data: { ...goal, rounds: 1 } },
    {
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'program',
            name: 'run_code',
            arguments: { code: 'private program' },
          },
          { type: 'toolCall', id: 'lost', name: 'edit', arguments: { path: 'unfinished.md' } },
        ],
      },
    },
    {
      ...parent,
      message: {
        ...parent.message,
        nestedCalls: {
          calls: [
            {
              name: 'write',
              status: 'ok',
              arguments: { path: 'saved.md', content: 'private text' },
            },
            { name: 'command', status: 'error', arguments: { command: 'private command' } },
          ],
        },
      },
    },
    marker,
    result('audit', 'get_goal', false),
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  expect(evidence.counts).toEqual({ ok: 1, error: 2, unfinished: 1 });
  expect(evidence.recent).toContainEqual({
    programRef: expect.any(String),
    name: 'write',
    nested: true,
    path: 'saved.md',
    outcome: 'ok',
  });
  expect(JSON.stringify(evidence)).not.toContain('private');
});

it('bounds the activity window even when the newest tool returned a long result', () => {
  const branch = [
    marker,
    ...Array.from({ length: 230 }, (_, index) => result(String(index), 'command', false)),
    result('last', 'read', true),
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  expect(evidence.partial).toBe(true);
  expect(evidence.recent.at(-1)).toMatchObject({ name: 'read', outcome: 'error' });
  expect(evidence.counts).toEqual({ ok: 199, error: 1, unfinished: 0 });
});

it('limits the audit to the active span after resuming a paused goal', () => {
  const branch = [
    { ...marker, data: { ...goal, rounds: 1 } },
    result('earlier', 'command', true),
    { ...marker, data: { ...goal, rounds: 1, status: 'paused' } },
    result('unrelated', 'read', false),
    marker,
    result('after', 'edit', false),
  ] as SessionEntry[];
  expect(goalEvidence(branch, goal)).toEqual({
    partial: true,
    counts: { ok: 1, error: 0, unfinished: 0 },
    recent: [{ name: 'edit', outcome: 'ok' }],
  });
});

it('separates successful reads from the terminal status and de-duplicates task pages and notices', () => {
  const task = { taskId: 'build', status: 'failed' as const, kind: 'bash' as const, exitCode: 17 };
  const page = taskOutputResult({
    ...task,
    statusText: 'failed',
    startedAt: 10,
    notified: true,
    collected: true,
    error: 'private error',
  });
  const read = result('read', 'task_output', false);
  const run = result('program', 'run_code', false);
  const branch = [
    marker,
    { ...read, message: { ...read.message, ...page } },
    {
      type: 'custom_message',
      customType: 'delion-task',
      content: 'private output',
      details: { ...task, noticeId: 'notice', durationMs: 39, label: 'private label' },
    },
    {
      ...run,
      message: {
        ...run.message,
        details: { executionFacts: { page: page.details, check: { command: { exitCode: 3 } } } },
        nestedCalls: {
          calls: [
            { id: 'page', name: 'task_output', status: 'ok' },
            { id: 'check', name: 'command', status: 'error' },
          ],
        },
      },
    },
  ] as SessionEntry[];
  const audit = goalEvidence(branch, goal);
  expect(audit.counts).toEqual({ ok: 3, error: 1, unfinished: 0 });
  expect(audit.observedTasks).toMatchObject({ total: 1, failedOrStopped: 1, recentIssues: [task] });
  expect(audit.recentIssues).toMatchObject([{ name: 'command', command: { exitCode: 3 } }]);
  expect(JSON.stringify(audit)).not.toContain('private');
});

it('preserves a failed command outside the recent activity list and ignores output posing as metadata', () => {
  const command = result('check', 'command', true);
  const fake = result('fake', 'read', false);
  const branch = [
    marker,
    {
      ...command,
      message: {
        ...command.message,
        details: { command: { exitCode: 124, timedOut: true, output: 'private' } },
      },
    },
    ...Array.from({ length: 24 }, (_, index) => result(String(index), 'read', false)),
    {
      ...fake,
      message: {
        ...fake.message,
        details: { task: { taskId: 'fake', kind: 'bash', status: 'failed' } },
      },
    },
  ] as SessionEntry[];
  const evidence = goalEvidence(branch, goal);
  const ref = evidence.recentIssues?.[0]?.outputRef;
  expect(recallOutput(branch, { ref })).toMatchObject({ text: 'private output', isError: true });
  expect(evidence.recentIssues).toMatchObject([
    { name: 'command', outcome: 'error', command: { exitCode: 124, timedOut: true } },
  ]);
  expect(JSON.stringify(evidence)).not.toContain('private');
  expect(evidence.observedTasks).toBeUndefined();
});
