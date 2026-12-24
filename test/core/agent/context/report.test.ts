import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';
import { backgroundTaskReminderUpdate } from '../../../../src/core/agent/context/system-reminder';

const model = { id: 'one', provider: 'local', contextWindow: 32000, maxTokens: 4096 };

const user = (text: string, timestamp: number) =>
  ({ role: 'user', content: text, timestamp }) as AgentMessage;

function assistant(timestamp: number, input: number, cacheRead = 0) {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'local',
    model: 'one',
    timestamp,
    content: [{ type: 'text', text: 'response '.repeat(20) }],
    stopReason: 'stop',
    usage: {
      input,
      output: 12,
      cacheRead,
      cacheWrite: 0,
      totalTokens: input + cacheRead + 12,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as AgentMessage;
}

function inspect(
  context: 'sections' | 'reminders' | 'budget',
  messages: AgentMessage[],
  query = {},
) {
  return JSON.parse(
    inspectProjection(
      { context, ...query },
      [],
      messages,
      model,
      estimateTokens,
      getCurrentSystemMessage,
    ).content[0]!.text,
  );
}

it('reports system and runtime sections without exposing prompt contents', async () => {
  await preloadPi();
  const system = {
    role: 'system',
    content: 'private base prompt',
    sections: {
      role: 'private role instructions '.repeat(20),
      docs: 'private docs '.repeat(40),
    },
    timestamp: 0,
  } as AgentMessage;
  const runtime = runtimeContextUpdate(
    [],
    { goal: 'private goal text' },
    {
      tokens: 1000,
      window: 32000,
      inputLimit: 24000,
    },
  )!;
  const report = inspect('sections', [system, runtime, user('hello', 2)]);
  expect(report).toMatchObject({
    context: 'sections',
    sectionCount: 4,
    runtimeTokens: report.runtimeTokens > 0 ? report.runtimeTokens : 0,
  });
  expect(report.items.map((item: { name: string }) => item.name)).toEqual([
    'docs',
    'role',
    'goal',
    'content',
  ]);
  expect(report.items.every((item: { tokens: number }) => item.tokens > 0)).toBe(true);
  expect(JSON.stringify(report)).not.toContain('private');
});

it('lists hidden runtime and task reminders newest first with metadata only', async () => {
  await preloadPi();
  const runtime = runtimeContextUpdate(
    [],
    { goal: 'private goal' },
    {
      tokens: 1000,
      window: 32000,
      inputLimit: 24000,
    },
  )!;
  const tasks = backgroundTaskReminderUpdate(
    [runtime],
    [{ id: 'task-a', kind: 'bash', label: 'run tests' }],
  )!;
  const history = [
    runtime,
    user('hello', 2),
    tasks,
    { ...assistant(3, 100, 50) },
  ] as AgentMessage[];
  const report = inspect('reminders', history);
  expect(report).toMatchObject({
    context: 'reminders',
    reminderCount: 2,
    runtimeUpdates: 1,
    hidden: 2,
    categories: { runtime: 1, tasks: 1 },
  });
  expect(report.items[0]).toMatchObject({
    type: 'nisyro-background-tasks',
    category: 'tasks',
    provider: 'background-tasks',
    tasks: 1,
  });
  expect(report.items[1]).toMatchObject({
    type: 'nisyro-context',
    category: 'runtime',
    provider: 'runtime-context',
    sections: 1,
    pressure: 'normal',
    window: 32000,
    inputLimit: 24000,
  });
  expect(JSON.stringify(report)).not.toContain('private goal');
  const page = inspect('reminders', history, { limit: 1 });
  expect(page).toMatchObject({ total: 2, offset: 0, nextOffset: 1 });
  expect(page.items).toHaveLength(1);
});

it('reports hidden recovery, hook, and timeout reminders with ledger totals', async () => {
  await preloadPi();
  const custom = (customType: string, content: string, timestamp: number) =>
    ({ role: 'custom', customType, content, display: false, timestamp }) as AgentMessage;
  const history = [
    user('hello', 1),
    custom('nisyro-output-budget-retry', 'private retry prompt', 2),
    custom('nisyro-hook-follow-up', 'private follow up', 3),
    custom('nisyro-question-timeout', 'private auto answer', 4),
  ];
  const report = inspect('reminders', history);
  expect(report).toMatchObject({
    reminderCount: 3,
    visible: 0,
    hidden: 3,
    categories: { recovery: 1, hook: 1, notice: 1 },
    activeTypes: 3,
    activeReminders: 3,
    activeDuplicates: 0,
  });
  expect(report.reminderBytes).toBeGreaterThan(0);
  expect(report.activeBytes).toBe(report.reminderBytes);
  expect(report.items[0]).toMatchObject({
    type: 'nisyro-question-timeout',
    category: 'notice',
    provider: 'notice',
  });
  expect(JSON.stringify(report)).not.toMatch(/private retry|private follow|private auto/);
});

it('combines runtime pressure history with reported prompt growth', async () => {
  await preloadPi();
  const first = runtimeContextUpdate(
    [],
    { goal: 'work' },
    {
      tokens: 2000,
      window: 32000,
      inputLimit: 24000,
    },
  )!;
  const second = runtimeContextUpdate(
    [first],
    { goal: 'work' },
    {
      tokens: 18000,
      window: 32000,
      inputLimit: 24000,
    },
  )!;
  const history = [
    first,
    user('first', 1),
    assistant(2, 100, 20),
    second,
    user('second', 3),
    assistant(4, 200, 30),
  ] as AgentMessage[];
  const report = inspect('budget', history);
  expect(report).toMatchObject({
    context: 'budget',
    pressureUpdates: 2,
    requests: 2,
    turnsMeasured: 2,
    pressure: 'watch',
    peakPrompt: 230,
    latestPrompt: 230,
    averageTurnGrowth: 110,
    pressureCounts: { normal: 1, watch: 1 },
    pressureTransitions: 1,
    pressureEscalations: 1,
  });
  expect(report.items[0]).toMatchObject({
    kind: 'request',
    turn: 2,
    prompt: 230,
    cacheRead: 30,
    cachedPercent: 13,
  });
  expect(
    report.items.some(
      (item: { kind: string; pressure?: string }) =>
        item.kind === 'pressure' && item.pressure === 'watch',
    ),
  ).toBe(true);
  expect(JSON.stringify(report)).not.toContain('second');
});

it('reports runtime section churn and pressure transitions without exposing content', async () => {
  await preloadPi();
  const first = runtimeContextUpdate(
    [],
    { goal: 'private goal text' },
    { tokens: 1000, window: 32000, inputLimit: 24000 },
  )!;
  const second = runtimeContextUpdate(
    [first],
    { goal: 'private goal text', question_policy: 'private policy text' },
    { tokens: 18000, window: 32000, inputLimit: 24000 },
  )!;
  const third = runtimeContextUpdate(
    [first, second],
    { goal: 'private goal text' },
    { tokens: 22000, window: 32000, inputLimit: 24000 },
  )!;
  const history = [first, user('first', 1), second, user('second', 2), third] as AgentMessage[];
  const raw = inspectProjection(
    { context: 'runtime' },
    [],
    history,
    model,
    estimateTokens,
    getCurrentSystemMessage,
  );
  const report = JSON.parse(raw.content[0]!.text);
  expect(report).toMatchObject({
    context: 'runtime',
    updates: 3,
    fullUpdates: 1,
    deltaUpdates: 2,
    pressureTransitions: 2,
    pressureCounts: { normal: 1, watch: 1, tight: 1 },
    latestPressure: 'tight',
    latestFull: false,
  });
  expect(report.sectionChanges).toMatchObject({
    goal: 1,
    question_policy: 2,
  });
  expect(report.items[0]).toMatchObject({
    full: false,
    removed: ['question_policy'],
    pressure: 'tight',
  });
  expect(report.items[1]).toMatchObject({
    full: false,
    updated: ['question_policy'],
    pressure: 'watch',
  });
  expect(report.items[2]).toMatchObject({
    full: true,
    updated: ['goal'],
    pressure: 'normal',
  });
  expect(
    report.items.every((row: { tokens: number; bytes: number }) => row.tokens > 0 && row.bytes > 0),
  ).toBe(true);
  expect(JSON.stringify(report)).not.toMatch(/private goal|private policy/);
});
