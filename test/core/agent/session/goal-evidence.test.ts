import { expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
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
