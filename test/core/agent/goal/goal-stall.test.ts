import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { GOAL } from '../../../../src/core/agent/goal/goal-evidence';
import { repeatedGoalReplies } from '../../../../src/core/agent/goal/goal-stall';
import { GOAL_TASK_OUTCOME } from '../../../../src/core/agent/goal/goal-tasks';
import { TASK_NOTICE } from '../../../../src/core/agent/tools/execution-facts';

const goal = { rounds: 4, status: 'active' as const, maxRounds: 20, objective: 'check progress' };
const round = (rounds: number, text = 'same') =>
  [
    { type: 'custom', customType: GOAL, data: { ...goal, rounds } },
    {
      type: 'message',
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] },
    },
  ] as SessionEntry[];

it('compares visible replies only within consecutive completed rounds of one objective', () => {
  const recent = [...round(3), ...round(4)];
  expect(repeatedGoalReplies([...round(1), ...round(2, 'different'), ...recent], goal)).toBe(2);
  expect(repeatedGoalReplies([...round(1), ...recent], goal)).toBe(2);
  expect(
    repeatedGoalReplies([...round(2), { type: 'compaction' } as SessionEntry, ...recent], goal),
  ).toBe(3);
  expect(repeatedGoalReplies(recent, { ...goal, objective: 'edited' })).toBe(0);
  expect(repeatedGoalReplies([...recent, ...round(5, '  ')], { ...goal, rounds: 5 })).toBe(0);
});

it('resets on user steering, tool activity, task updates, interruptions and explicit recovery boundaries', () => {
  const boundaries = [
    { type: 'message', message: { role: 'user' } },
    { type: 'message', message: { role: 'toolResult' } },
    { type: 'message', message: { role: 'assistant', stopReason: 'aborted' } },
    { type: 'custom_message', customType: TASK_NOTICE },
    { type: 'custom', customType: GOAL_TASK_OUTCOME },
    { type: 'custom', customType: GOAL, data: { ...goal, rounds: 3, status: 'paused' } },
    { type: 'context_edit' },
    { type: 'branch_summary' },
  ] as SessionEntry[];
  for (const boundary of boundaries)
    expect(repeatedGoalReplies([...round(2), ...round(3), boundary, ...round(4)], goal)).toBe(1);
});
