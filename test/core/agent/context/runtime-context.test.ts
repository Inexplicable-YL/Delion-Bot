import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';

it('uses the earlier automatic threshold for pressure and restores the physical input budget when reset', () => {
  const usage = { window: 128000, inputLimit: 100000, tokens: 7900 };
  const custom = { ...usage, autoCompactAt: 8000 };
  const active = runtimeContextUpdate([], { goal: 'continue' }, custom)!;
  expect(active.details.budget).toMatchObject({
    pressure: 'critical',
    inputLimit: 100000,
    autoCompactAt: 8000,
  });
  expect(active.details.budget!.remaining).toBeLessThan(100);
  expect(runtimeContextUpdate([active], { goal: 'continue' }, custom)).toBeUndefined();
  const reset = runtimeContextUpdate([active], { goal: 'continue' }, usage)!;
  expect(reset.details.budget).toMatchObject({ pressure: 'normal', remaining: 92100 });
  expect(
    runtimeContextUpdate(
      [active, reset],
      { goal: 'continue' },
      { ...usage, autoCompactAt: 150000 },
    ),
  ).toBeUndefined();
});

it('adds a pressure reminder once per band and avoids repeated updates near a threshold', () => {
  const messages: AgentMessage[] = [];
  const send = (tokens: number) => {
    const update = runtimeContextUpdate(
      messages,
      { goal: 'original goal' },
      { tokens, window: 128000, inputLimit: 100000 },
    );
    if (update) messages.push(structuredClone(update));
    return update?.details.budget?.pressure;
  };
  expect(send(1000)).toBe('normal');
  expect(send(66000)).toBeUndefined();
  expect(send(70000)).toBe('watch');
  expect(send(69000)).toBeUndefined();
  expect(send(86000)).toBe('tight');
  expect(send(84000)).toBeUndefined();
  expect(send(96000)).toBe('critical');
  expect(send(101000)).toBeUndefined();
  expect(send(92000)).toBeUndefined();
  expect(send(61000)).toBe('normal');
  expect(messages).toHaveLength(5);
});

it('updates the budget on model changes and restores all instructions after a summary separates the baseline', () => {
  const sections = { goal: 'finish migration', question_policy: 'ask for input' };
  const usage = { tokens: 1000, window: 128000, inputLimit: 100000 };
  const first = runtimeContextUpdate([], sections, usage)!;
  const next = runtimeContextUpdate([first], sections, {
    ...usage,
    window: 64000,
    inputLimit: 48000,
  })!;
  expect(next.details.full).toBe(false);
  expect(next.content).not.toContain(sections.goal);
  const summary = {
    role: 'branchSummary' as const,
    fromId: 'origin',
    summary: 'prior work',
    timestamp: 3,
  };
  const restored = runtimeContextUpdate([first, summary, next], sections, usage)!;
  expect(restored.details.full).toBe(true);
  expect(restored.content).toContain(sections.goal);
  expect(restored.content).toContain(sections.question_policy);
  expect(runtimeContextUpdate([summary, next, restored], sections, usage)).toBeUndefined();
});

it('refreshes edited sections during pressure without duplicating unchanged instructions', () => {
  const sections = { goal: 'current objective', user_background: 'user preference' };
  const usage = { tokens: 95000, window: 128000, inputLimit: 100000 };
  const first = runtimeContextUpdate([], sections, usage)!;
  const revised = { goal: 'new objective', user_background: sections.user_background };
  const delta = runtimeContextUpdate([first], revised, usage)!;
  expect(delta.content).toContain(revised.goal);
  expect(delta.content).not.toContain(sections.user_background);
  expect(runtimeContextUpdate([first, delta], revised, usage)).toBeUndefined();
});
