import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';
import {
  GOAL_ROUND,
  goalHandoff,
  goalRecovery,
  goalRequestContext,
} from '../../../../src/core/agent/goal/goal-continuation';
import { goalPrompt } from '../../../../src/core/agent/goal/goal-prompt';
import { resultRef } from '../../../../src/core/agent/context/result-history';
import { GOAL, goalRoundHistory } from '../../../../src/core/agent/goal/goal-evidence';

const goal = {
  objective: 'private objective',
  status: 'active' as const,
  rounds: 2,
  maxRounds: 10,
};
const marker = { type: 'custom', customType: GOAL, data: goal, id: 'current' };
const command = (id: string, code: number) => ({
  role: 'toolResult' as const,
  toolCallId: id,
  toolName: 'command',
  timestamp: 1,
  content: [{ type: 'text' as const, text: 'private log' }],
  isError: false,
  details: { command: { exitCode: code } },
});

it('keeps the objective stable across rounds and restricts the handoff to current-round facts', () => {
  const first = command('first', 8);
  const current = command('current', 4);
  const branch = [
    { ...marker, id: 'old', data: { ...goal, rounds: 1 } },
    { type: 'message', message: first },
    marker,
    { type: 'message', message: current },
    { type: 'compaction' },
    ...Array.from({ length: 48 }, (_, i) => ({ type: 'message', message: command('ok' + i, 0) })),
  ] as SessionEntry[];
  const prompt = goalHandoff(branch, goal, new Map([['build', 10]]), 32000);
  expect(prompt).toContain(resultRef(current));
  expect(prompt).not.toContain(resultRef(first));
  expect(prompt).toContain('build');
  expect(prompt).not.toContain('private');
  expect(goalPrompt(goal)).toBe(goalPrompt({ ...goal, rounds: 3 }));
  expect(goalPrompt(goal)).not.toBe(goalPrompt({ ...goal, objective: 'new direction' }));
});

it('bounds the round evidence by encoded size without splitting references or quoting raw tool arguments', () => {
  const branch = [
    marker,
    ...Array.from({ length: 50 }, (_, i) => ({
      type: 'message',
      message: command('failure' + i, 2),
    })),
  ] as SessionEntry[];
  const prompt = goalHandoff(branch, goal, undefined, 8192);
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(768);
  const records = prompt
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  expect(records.find((record) => record.operations)).toMatchObject({ operations: { error: 50 } });
  expect(records.find((record) => record.issue)).toMatchObject({
    issue: { outputRef: resultRef(command('failure49', 2)) },
  });
  expect(prompt).not.toContain('private');
});

it('agrees with the round audit on partial programs, pending work and successful file changes', () => {
  const program: Extract<AgentMessage, { role: 'toolResult' }> = {
    ...command('partial', 0),
    toolName: 'run_code',
    nestedCalls: {
      complete: false,
      calls: [
        {
          name: 'write',
          id: 'saved',
          status: 'ok' as const,
          arguments: { path: 'done.md', content: 'private payload' },
        },
        {
          name: 'edit',
          id: 'interrupted',
          status: 'unfinished' as const,
          arguments: { path: 'pending.md', oldText: 'private original' },
        },
      ],
    },
  };
  const branch = [marker, { type: 'message', message: program }] as SessionEntry[];
  const audit = goalRoundHistory(branch, goal, goal.rounds);
  const prompt = goalHandoff(branch, goal, undefined, 32768);
  const records = prompt
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  expect(records.find((record) => record.operations)).toMatchObject({
    operations: audit.counts,
    changedPaths: audit.changedPaths.length,
  });
  expect(records.filter((item) => item.changed).map((item) => item.changed)).toEqual(['done.md']);
  expect(records.filter((item) => item.issue)).toMatchObject([
    { issue: { programRef: resultRef(program), callOffset: 1 } },
    { issue: { outputRef: resultRef(program), callsComplete: false } },
  ]);
  expect(prompt).not.toContain('private');
});

it('recovers only the last active round across a pause and excludes unrelated work and edited goals', () => {
  const current = { ...goal, rounds: 3 };
  const before = command('before', 2);
  const after = command('after', 7);
  const branch = [
    marker,
    { type: 'message', message: before },
    { ...marker, id: 'paused', data: { ...goal, status: 'paused' } },
    { type: 'message', message: after },
    { type: 'compaction' },
    { ...marker, id: 'resumed', data: current },
  ] as SessionEntry[];
  const prompt = goalRecovery(branch, current, undefined, 8192);
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(768);
  expect(prompt).toContain(resultRef(before));
  expect(prompt).not.toContain(resultRef(after));
  const edited = { ...current, objective: 'different' };
  branch.push({ ...marker, id: 'edited', data: edited } as SessionEntry);
  expect(goalRecovery(branch, edited, undefined, 8192)).not.toContain(resultRef(before));
});

it('restores the current round only when a summary discarded the handoff and avoids reissuing it on tool steps', () => {
  const next = { ...goal, rounds: 3, maxRounds: 3 };
  const handoff = {
    role: 'custom',
    customType: GOAL_ROUND,
    display: false,
    timestamp: 1,
    content: goalHandoff([marker] as SessionEntry[], { ...goal, maxRounds: 3 }, undefined, 8192),
  } as AgentMessage;
  const summary = {
    role: 'compactionSummary',
    summary: 'partial progress',
    tokensBefore: 10000,
    timestamp: 2,
  } as AgentMessage;
  const update = (messages: AgentMessage[]) => {
    const { prompt, round } = goalRequestContext(messages, next);
    return runtimeContextUpdate(
      messages,
      { goal: prompt },
      { tokens: 300, window: 32000, inputLimit: 24000 },
      round,
    );
  };
  const header = JSON.stringify({ goalRound: 3, maxRounds: 3 });
  const recovered = update([handoff, summary])!;
  expect(recovered.content).toContain(header);
  expect(recovered.content).toContain(next.objective);
  expect(update([handoff, summary, recovered])).toBeUndefined();
  const retained = update([summary, handoff])!;
  expect(retained.content).not.toContain(header);
  expect(retained.content).toContain(next.objective);
});
