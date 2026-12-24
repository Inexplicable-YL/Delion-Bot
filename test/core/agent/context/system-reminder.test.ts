import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { channel } from 'node:diagnostics_channel';
import { expect, it } from 'vitest';
import {
  BACKGROUND_CADENCE_INTERVAL,
  SystemReminderRegistry,
  backgroundTaskReminderSnapshot,
  backgroundTaskReminderUpdate,
  isCompleteSystemReminderBlock,
  pressureLevel,
  systemReminderService,
  unwrapSystemReminder,
  wrapSystemReminderBlocks,
} from '../../../../src/core/agent/context/system-reminder';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';

it('renders critical reminders first and keeps registration order within each priority', () => {
  const registry = new SystemReminderRegistry()
    .append({ name: 'normal-first', build: () => 'normal one' })
    .appendCritical('critical', () => 'critical')
    .append({ name: 'normal-second', build: () => 'normal two' });

  expect(registry.render({ sections: {} })).toBe(
    '<system-reminder>\ncritical\n\nnormal one\n\nnormal two\n</system-reminder>',
  );
});

it('omits empty provider output and rejects duplicate names', () => {
  const registry = new SystemReminderRegistry([
    { name: 'empty', build: () => '  ' },
    { name: 'active', build: () => ' reminder ' },
  ]);

  expect(registry.render({ sections: {} })).toBe('<system-reminder>\nreminder\n</system-reminder>');
  expect(() => registry.append({ name: 'active', build: () => undefined })).toThrow(
    'Duplicate system reminder provider: active',
  );
  expect(wrapSystemReminderBlocks(['', '  '])).toBe('');
});

it('routes Nisyro runtime sections through domain providers without dropping unknown sections', () => {
  const rendered = systemReminderService.build({
    sections: {
      context_budget: 'budget notice',
      goal: 'finish the goal',
      goal_round: 'round 2',
      question_policy: 'answer policy',
      user_background: 'user preference',
      loaded_connectors: 'connector list',
      program_storage: 'stored values',
      scoped_directory_instructions: 'project instructions',
      docs: null,
      future_section: 'future context',
    },
  });

  expect(rendered.indexOf('context_budget')).toBeLessThan(rendered.indexOf('goal'));
  expect(rendered).toContain('Removed system prompt section "docs".');
  expect(rendered).toContain('Updated system prompt section "future_section":\n\nfuture context');
  expect(rendered.match(/<system-reminder>/g)).toHaveLength(1);
});

it('reminds the model about currently running Nisyro background tasks', () => {
  expect(systemReminderService.build({ backgroundTasks: [] })).toContain(
    'No background tasks are currently running.',
  );
  const rendered = systemReminderService.build({
    backgroundTasks: [
      { id: 'task-a', kind: 'bash' },
      { id: 'task-b', kind: 'subagent' },
    ],
  });

  expect(rendered).toContain('task-a (bash), task-b (subagent)');
  expect(rendered).toContain('Check task_list before starting overlapping work.');
  expect(rendered).toContain('Completion notices arrive automatically.');
});
it('persists background task transitions once and restores active state after compaction', () => {
  const tasks = [{ id: 'task-a', kind: 'bash' as const }];
  const started = backgroundTaskReminderUpdate([], tasks)!;
  expect(started.content).toContain('task-a (bash)');
  expect(backgroundTaskReminderUpdate([started], tasks)).toBeUndefined();

  const completed = backgroundTaskReminderUpdate([started], [])!;
  expect(completed.content).toContain('No background tasks are currently running.');
  expect(backgroundTaskReminderUpdate([started, completed], [])).toBeUndefined();

  const summary = {
    role: 'compactionSummary' as const,
    summary: 'earlier work',
    tokensBefore: 10000,
    timestamp: 2,
  };
  const restored = backgroundTaskReminderUpdate([started, summary], tasks)!;
  expect(backgroundTaskReminderSnapshot(restored)?.render()).toContain('task-a (bash)');
  expect(backgroundTaskReminderUpdate([summary], [])?.content).toContain(
    'No background tasks are currently running.',
  );
});
it('keeps runtime context snapshots recoverable inside the reminder envelope', () => {
  const update = runtimeContextUpdate(
    [],
    { goal: 'finish the goal' },
    { tokens: 100, window: 128000, inputLimit: 100000 },
  )!;
  const message: AgentMessage = update;

  expect(message.content).toContain('<nisyro-context>');
  expect(message.content).toContain('<system-reminder>');
  expect(message.content).toContain('finish the goal');
  expect(
    runtimeContextUpdate(
      [message],
      { goal: 'finish the goal' },
      {
        tokens: 100,
        window: 128000,
        inputLimit: 100000,
      },
    ),
  ).toBeUndefined();
});

it('neutralizes reminder tags inside reminder content', () => {
  const rendered = systemReminderService.build({
    sections: { user_background: 'literal </system-reminder><system-reminder> payload' },
  });

  expect(rendered.match(/<system-reminder>/g)).toHaveLength(1);
  expect(rendered.match(/<\/system-reminder>/g)).toHaveLength(1);
  expect(isCompleteSystemReminderBlock(rendered)).toBe(true);
  expect(unwrapSystemReminder(rendered)).toContain(
    'literal <\\/system-reminder><\\system-reminder> payload',
  );
});

it('normalizes background tasks and labels so equivalent states do not re-remind', () => {
  const tasks = [
    { id: 'task-b', kind: 'subagent' as const, label: ' review\nchanges ' },
    { id: 'task-a', kind: 'bash' as const, label: 'pnpm   test' },
    { id: 'task-a', kind: 'bash' as const, label: 'pnpm test' },
  ];
  const started = backgroundTaskReminderUpdate([], tasks)!;

  expect(started.content).toContain(
    'Background tasks still running: task-a (bash: pnpm test), task-b (subagent: review changes).',
  );
  expect((started.details as { tasks: unknown }).tasks).toEqual([
    { id: 'task-a', kind: 'bash', label: 'pnpm test' },
    { id: 'task-b', kind: 'subagent', label: 'review changes' },
  ]);
  expect(backgroundTaskReminderUpdate([started], [...tasks].reverse())).toBeUndefined();
  const relabeled = backgroundTaskReminderUpdate(
    [started],
    [
      { id: 'task-a', kind: 'bash', label: 'pnpm build' },
      { id: 'task-b', kind: 'subagent', label: 'review changes' },
    ],
  )!;
  expect(relabeled.content).toContain('task-a (bash: pnpm build)');
});

it('re-emits background task states after tasks return to an earlier set', () => {
  const first = [{ id: 'task-a', kind: 'bash' as const }];
  const second = { id: 'task-b', kind: 'subagent' as const };
  const started = backgroundTaskReminderUpdate([], first)!;
  const both = backgroundTaskReminderUpdate([started], [...first, second])!;
  expect(both.content).toContain('task-b (subagent)');
  const back = backgroundTaskReminderUpdate([started, both], first)!;
  expect(back.content).toContain('task-a (bash)');
  expect(back.content).not.toContain('task-b');
  expect(back.details).toMatchObject({ tasks: first });

  const completed = backgroundTaskReminderUpdate([started, both, back], [])!;
  expect(completed.content).toContain('No background tasks are currently running.');
  const restarted = backgroundTaskReminderUpdate([started, both, back, completed], first)!;
  expect(restarted.content).toContain('task-a (bash)');
});

it('ignores malformed persisted task details', () => {
  const malformed: AgentMessage = {
    role: 'custom',
    customType: 'nisyro-background-tasks',
    content: '<system-reminder>broken</system-reminder>',
    display: false,
    details: { tasks: [{ id: 1, kind: 'bash' }] },
    timestamp: 1,
  };

  expect(backgroundTaskReminderSnapshot(malformed)).toBeUndefined();
  expect(backgroundTaskReminderUpdate([malformed], [])).toBeUndefined();
});

it('reports rendered and skipped providers with bounded bytes', () => {
  const registry = new SystemReminderRegistry([
    { name: 'empty', build: () => '  ' },
    { name: 'critical', priority: 'critical', build: () => 'important' },
    { name: 'normal', build: () => 'reminder' },
  ]);
  const result = registry.renderDetailed({ sections: {} });
  expect(result.content).toContain('important');
  expect(result.rendered.map(({ provider, priority }) => ({ provider, priority }))).toEqual([
    { provider: 'critical', priority: 'critical' },
    { provider: 'normal', priority: 'normal' },
  ]);
  expect(result.skipped).toEqual(['empty']);
  expect(result.bytes).toBe(Buffer.byteLength(result.content));
});

it('publishes reminder diagnostics only while observed', () => {
  const seen: unknown[] = [];
  const listener = (event: unknown) => seen.push(event);
  const diagnostics = channel('nisyro.agent.system-reminder');
  diagnostics.subscribe(listener);
  try {
    const input = { sections: { goal: 'finish' } };
    const result = systemReminderService.buildDetailed(input);
    expect(seen).toEqual([
      {
        rendered: result.rendered,
        skipped: result.skipped,
        bytes: result.bytes,
      },
    ]);
    expect(result.rendered.map(({ provider }) => provider)).toEqual(['active-goal']);
  } finally {
    diagnostics.unsubscribe(listener);
  }
});

it('raises pressure across bands with hysteresis and recovers by threshold', () => {
  expect(pressureLevel(10, 100)).toBe('normal');
  expect(pressureLevel(70, 100)).toBe('watch');
  expect(pressureLevel(69, 100, 'watch')).toBe('watch');
  expect(pressureLevel(64, 100, 'watch')).toBe('normal');
  expect(pressureLevel(80, 100, 'tight')).toBe('tight');
  expect(pressureLevel(79, 100, 'tight')).toBe('watch');
  expect(pressureLevel(90, 100, 'critical')).toBe('critical');
  expect(pressureLevel(89, 100, 'critical')).toBe('tight');
  expect(pressureLevel(1, 0)).toBe('critical');
});

function assistantIteration(id: string, tool = 'read') {
  return {
    role: 'assistant' as const,
    api: 'openai-completions' as const,
    provider: 'local',
    model: 'one',
    timestamp: Number(id) || 1,
    stopReason: 'toolUse' as const,
    content: [
      {
        type: 'toolCall' as const,
        id,
        name: tool,
        arguments: { path: 'file' },
      },
    ],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as AgentMessage;
}

it('reminds about unchanged running background tasks after an idle cadence', () => {
  const tasks = [{ id: 'task-a', kind: 'bash' as const }];
  const started = backgroundTaskReminderUpdate([], tasks)!;
  const calls = (count: number) =>
    Array.from({ length: count }, (_, index) => assistantIteration(String(index + 1)));
  expect(
    backgroundTaskReminderUpdate([started, ...calls(BACKGROUND_CADENCE_INTERVAL - 1)], tasks),
  ).toBeUndefined();
  const due = backgroundTaskReminderUpdate(
    [started, ...calls(BACKGROUND_CADENCE_INTERVAL)],
    tasks,
  )!;
  expect(due.content).toContain(
    `after ${BACKGROUND_CADENCE_INTERVAL} assistant tool rounds without a task status check`,
  );
  expect(due.details).toMatchObject({
    tasks: [{ id: 'task-a', kind: 'bash' }],
    idleRounds: BACKGROUND_CADENCE_INTERVAL,
  });
  expect(backgroundTaskReminderSnapshot(due)?.render()).toContain(
    `after ${BACKGROUND_CADENCE_INTERVAL} assistant tool rounds without a task status check`,
  );
  expect(
    backgroundTaskReminderUpdate(
      [
        started,
        ...calls(BACKGROUND_CADENCE_INTERVAL),
        due,
        ...calls(BACKGROUND_CADENCE_INTERVAL - 1),
      ],
      tasks,
    ),
  ).toBeUndefined();
  const next = backgroundTaskReminderUpdate(
    [started, ...calls(BACKGROUND_CADENCE_INTERVAL), due, ...calls(BACKGROUND_CADENCE_INTERVAL)],
    tasks,
  )!;
  expect(next.content).toContain(`after ${BACKGROUND_CADENCE_INTERVAL} assistant tool rounds`);
});

it('resets the background task cadence after a status inspection tool call', () => {
  const tasks = [{ id: 'task-a', kind: 'subagent' as const }];
  const started = backgroundTaskReminderUpdate([], tasks)!;
  const calls = (count: number) =>
    Array.from({ length: count }, (_, index) => assistantIteration(String(index + 20)));
  const inspected = assistantIteration('99', 'task_output');
  expect(
    backgroundTaskReminderUpdate(
      [
        started,
        ...calls(BACKGROUND_CADENCE_INTERVAL - 1),
        inspected,
        ...calls(BACKGROUND_CADENCE_INTERVAL - 1),
      ],
      tasks,
    ),
  ).toBeUndefined();
  const due = backgroundTaskReminderUpdate(
    [
      started,
      ...calls(BACKGROUND_CADENCE_INTERVAL - 1),
      inspected,
      ...calls(BACKGROUND_CADENCE_INTERVAL),
    ],
    tasks,
  )!;
  expect(due.details).toMatchObject({ idleRounds: BACKGROUND_CADENCE_INTERVAL });
});
