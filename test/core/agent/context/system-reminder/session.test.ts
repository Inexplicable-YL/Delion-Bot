import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { channel } from 'node:diagnostics_channel';
import { expect, it, vi } from 'vitest';
import {
  COLD_START_COOLDOWN_MS,
  SessionReminders,
  SystemReminderRegistry,
  reminderConfig,
  reminderMode,
  reminderParts,
  reminderLedger,
  packReminders,
  reminderCadence,
  backgroundTaskReminderUpdate,
} from '../../../../../src/core/agent/context/system-reminder';
import { runtimeContextUpdate } from '../../../../../src/core/agent/context/runtime-context';
import { reminderReport } from '../../../../../src/core/agent/context/report/reminders';
import { consolidateUpdates } from '../../../../../src/core/agent/context/control-window';

const model = { id: 'test', provider: 'local' };
const request = {
  model,
  workspace: 'project' as const,
  fullAccess: false,
  readOnly: false,
  ptc: false,
  tools: new Set(['ask_user', 'task_list', 'task_output', 'write', 'read_skill']),
};
const user: AgentMessage = { role: 'user', content: '<ask-user-guidance>', timestamp: 0 };
const summary: AgentMessage = {
  role: 'compactionSummary',
  summary: 'trim',
  tokensBefore: 500,
  timestamp: 1,
};
const users = (count: number) => Array<AgentMessage>(count).fill(user);

it('persists one envelope and replays individual providers without splitting quoted data', () => {
  const service = new SessionReminders('main');
  const input = {
    ...request,
    backgroundTasks: [{ id: 'job', kind: 'bash' as const }],
    catalog: [{ name: 'demo', description: 'render' }],
  };
  const turn = service.prepare(input);
  const first = turn.updates([user], [], 1);
  expect(first).toHaveLength(1);
  const usage = { tokens: 10, window: 20000, inputLimit: 18000, questionPolicy: 'block' as const };
  const context = runtimeContextUpdate([], { goal: 'test' }, usage)!;
  const pending = service.pending('📋\n\n<nisyro-context>\n</system-reminder>')!;
  const combined = packReminders([pending, ...first.flatMap(reminderParts), context])!;
  const saved = JSON.parse(JSON.stringify(combined)) as typeof combined;
  const content = String(saved.content);
  for (const tag of ['nisyro-context', 'system-reminder', 'ask-user-policy', 'ask-user-guidance']) {
    expect(content.split('<' + tag + '>')).toHaveLength(2);
    expect(content.split('</' + tag + '>')).toHaveLength(2);
  }
  expect(content).toContain('When to ask');
  expect(content).toContain('Current policy');
  expect(content).toContain('📋\n\n<\\nisyro-context>');
  expect(turn.project([saved])[0]).toBe(saved);
  expect(turn.updates([saved], [], 2)).toHaveLength(0);
  expect(runtimeContextUpdate([saved], { goal: 'test' }, usage)).toBeUndefined();
  const ledger = reminderLedger([saved]);
  const originals = [...first.flatMap(reminderParts), context];
  for (const [type, state] of Object.entries(reminderLedger(originals)))
    expect(ledger[type]?.activeFingerprint).toBe(state.activeFingerprint);
  const report = reminderReport([saved], () => 100);
  expect(report.summary).toMatchObject({
    runtimeUpdates: 1,
    activeBytes: Buffer.byteLength(content),
    reminderBytes: Buffer.byteLength(content),
    reminderTokens: 100,
  });
  expect(report.rows.map((row) => row.type).sort()).toEqual(Object.keys(ledger).sort());
  expect(JSON.stringify(report)).not.toContain('📋');
  const branch: SessionEntry[] = [
    {
      ...saved,
      type: 'custom_message',
      id: 'a',
      parentId: null,
      timestamp: new Date(1).toISOString(),
    },
  ];
  expect(
    turn
      .updates([summary], branch, 2)
      .flatMap(reminderParts)
      .map((p) => p.customType),
  ).not.toContain('nisyro-reminder-skill-catalog');
  expect(turn.project([{ ...saved, content: content.slice(0, 100) }])).toEqual([]);
});

it('compacts only superseded runtime sections inside a mixed envelope', () => {
  const turn = new SessionReminders('main').prepare(request);
  const usage = { tokens: 0, window: 8192, inputLimit: 4096 };
  const first = runtimeContextUpdate([], { goal: 'stale'.repeat(1000) }, usage)!;
  const source = packReminders([...turn.updates([user], []).flatMap(reminderParts), first])!;
  const next = runtimeContextUpdate([source], { goal: 'current' }, usage)!;
  const result = consolidateUpdates([source, user, next], 4096);
  expect(result.messages).toHaveLength(3);
  expect(result.messages[0]).toMatchObject({ content: expect.stringContaining('<media-output>') });
  expect(JSON.stringify(result.messages)).not.toContain('stale');
  expect(runtimeContextUpdate(result.messages, { goal: 'current' }, usage)).toBeUndefined();
  expect(source.content).toContain('stale');
});

it('resolves framework-specific and critical chains without collisions', () => {
  const main = { name: 'local', build: () => 'chat' };
  const registry = new SystemReminderRegistry()
    .appendFor('main', main)
    .appendCritical('urgent', () => 'urgent')
    .appendFor('subagent', { ...main, build: () => 'worker' });
  expect(registry.resolveCritical('main').map((p) => p.name)).toEqual(['urgent']);
  expect(registry.render({}, 'main')).toContain('urgent\n\nchat');
  expect(registry.render({}, 'subagent')).toContain('worker');
  expect(() => registry.append(main)).toThrow('Duplicate');
  expect(() => registry.appendFor('main', main)).toThrow('Duplicate');
});

it('validates overrides, handles critical and disabled model prefixes and redacts diagnostics', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(reminderConfig('{"secretNames":["value=private"]}')).toEqual({});
    expect(reminderConfig('{"providers":{"async-audit":{"intervals":[0]}}}')).toEqual({});
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
  } finally {
    warn.mockRestore();
  }
  const config = reminderConfig(
    '{"disabledModelPrefixes":["local/test"],"criticalOnlyModelPrefixes":["tiny"],"providers":{"media-output":{"intervals":["2",4]}}}',
  );
  expect(config.providers?.['media-output']?.intervals).toEqual([2, 4]);
  expect(reminderMode(config, model)).toBe('off');
  const service = new SessionReminders('main', config);
  const normal = service.prepare({ ...request, model: { ...model, id: 'other' } });
  const previous = normal.updates([user], []);
  expect(previous).toHaveLength(1);
  expect(reminderParts(previous[0]!)).toHaveLength(3);
  const critical = service.prepare({ ...request, model: { ...model, id: 'tiny-2' } });
  const projected = critical.project(previous);
  expect(projected).toHaveLength(1);
  expect(projected[0]).toMatchObject({ content: expect.stringContaining('<async-audit>') });
  expect(projected[0]).toMatchObject({ content: expect.stringContaining('<media-output>') });
  expect(JSON.stringify(projected)).not.toContain('ask-user-guidance');
  const off = service.prepare(request);
  expect(off.project(previous)).toEqual([]);
  expect(off.updates([user], [])).toEqual([]);
  expect(off.project([service.pending('event')!])[0]).toMatchObject({ content: 'event' });
  expect(service.pending(' </system-reminder> ')?.content).toContain('<\\/system-reminder>');
  expect(
    new SessionReminders('subagent')
      .prepare(request)
      .updates([user], [])
      .map((m) => m.customType),
  ).toEqual(['nisyro-reminder-async-audit']);
});

it('counts actual turns independently, caps each backoff and restarts after a summary', () => {
  const turn = new SessionReminders('main', {
    providers: { 'media-output': { intervals: [2, 3] } },
  }).prepare(request);
  const messages: AgentMessage[] = [user];
  const advance = (count: number) => {
    messages.push(...users(count));
    const updates = turn.updates(messages, []);
    messages.push(...updates);
    expect(updates.length).toBeLessThanOrEqual(1);
    return updates.flatMap(reminderParts).map((m) => m.customType);
  };
  expect(advance(0)).toHaveLength(3);
  expect(advance(0)).toEqual([]);
  expect(advance(1)).toEqual([]);
  expect(advance(1)).toEqual(['nisyro-reminder-media-output']);
  expect(advance(3)).toEqual(['nisyro-reminder-async-audit', 'nisyro-reminder-media-output']);
  expect(advance(3)).toEqual(['nisyro-reminder-media-output']);
  messages.push(summary);
  expect(advance(0)).toHaveLength(3);
  expect(
    reminderCadence([...users(5), summary, user], {
      customType: 'x',
      interval: 2,
      countTurns: true,
    }),
  ).toMatchObject({ turns: 1, due: false });
});

it('cools an unchanged catalog across compaction, handles changes immediately and reflects only successful skill reads', () => {
  const catalog = [
    { name: 'docs', description: 'first' },
    { name: 'hidden', description: 'other', disableModelInvocation: true },
  ];
  const service = new SessionReminders('main');
  const turn = service.prepare({ ...request, tools: new Set(['read_skill']), catalog });
  const first = turn.updates([user], [], 1)[0]!;
  expect(first.content).not.toContain('hidden');
  const branch: SessionEntry[] = [
    {
      ...first,
      type: 'custom_message',
      id: 'a',
      parentId: null,
      timestamp: new Date(1).toISOString(),
    },
  ];
  expect(turn.updates([summary], branch, 100)).toEqual([]);
  expect(turn.updates([summary], branch, 1 + COLD_START_COOLDOWN_MS)).toHaveLength(1);
  expect(turn.updates([first, user], branch, 1 + COLD_START_COOLDOWN_MS)).toHaveLength(1);
  catalog[0]!.description = 'second';
  const changed = turn.updates([first, user], branch, 2);
  expect(changed).toHaveLength(1);
  const result = {
    role: 'toolResult' as const,
    toolName: 'read_skill',
    toolCallId: 'a',
    content: [],
    details: { revision: 'ok' },
    timestamp: 5,
    isError: true,
  };
  expect(turn.updates([...changed, result], branch, 6)).toEqual([]);
  expect(turn.updates([...changed, { ...result, isError: false }], branch, 6)[0]?.customType).toBe(
    'nisyro-reminder-skill-evolution',
  );
});

it('uses explicitly allowed local variable names only and drops prior names outside full access', () => {
  const seen: unknown[] = [];
  const diagnostics = channel('nisyro.agent.system-reminder.provider');
  const listener = (event: unknown) => seen.push(event);
  diagnostics.subscribe(listener);
  vi.stubEnv('TEST_EXAMPLE_KEY', 'private-value');
  try {
    const service = new SessionReminders('main', {
      secretNames: ['TEST_EXAMPLE_KEY', 'TEST_EXAMPLE_KEY'],
    });
    const full = { ...request, tools: new Set(['command']), fullAccess: true, readOnly: true };
    const turn = service.prepare(full);
    const updates = turn.updates([user], []);
    expect(String(updates[0]?.content).match(/TEST_EXAMPLE_KEY/g)).toHaveLength(1);
    expect(turn.updates(updates, [])).toEqual([]);
    expect(service.prepare({ ...full, workspace: 'remote' }).project(updates)).toEqual([]);
    expect(service.prepare({ ...full, fullAccess: false }).project(updates)).toEqual([]);
    expect(JSON.stringify(updates)).not.toContain('private-value');
    expect(JSON.stringify(seen)).not.toContain('TEST_EXAMPLE_KEY');
    expect(seen).toContainEqual(
      expect.objectContaining({ provider: 'secret-env', reason: 'unchanged' }),
    );
  } finally {
    diagnostics.unsubscribe(listener);
    vi.unstubAllEnvs();
  }
});

it('declares non-default question policy once and explicitly restores automatic mode', () => {
  const usage = { tokens: 1, window: 20000, inputLimit: 18000 };
  const first = runtimeContextUpdate([user], {}, { ...usage, questionPolicy: 'auto' })!;
  expect(first.content).not.toContain('ask-user-policy');
  const block = runtimeContextUpdate([first], {}, { ...usage, questionPolicy: 'block' })!;
  expect(block.content).toContain('every ask_user');
  expect(
    runtimeContextUpdate([first, block], {}, { ...usage, questionPolicy: 'block' }),
  ).toBeUndefined();
  const restored = runtimeContextUpdate([first, block], {}, { ...usage, questionPolicy: 'auto' })!;
  expect(restored.content).toContain('follows the async parameter again');
  expect(
    runtimeContextUpdate([first, block, restored], {}, { ...usage, questionPolicy: 'auto' }),
  ).toBeUndefined();
  expect(
    runtimeContextUpdate([first, block, summary], {}, { ...usage, questionPolicy: 'goal-skip' })!
      .content,
  ).toContain('60 seconds');
});

it('backs off task inspections and resets after a successful nested check', () => {
  const tasks = [{ id: 'one', kind: 'bash' as const }];
  const policy = { intervals: [1, 2] };
  const initial = backgroundTaskReminderUpdate([], tasks, policy)!;
  const iteration = {
    role: 'assistant',
    content: [{ type: 'toolCall', name: 'read', arguments: {}, id: 'id' }],
  } as AgentMessage;
  const reminder = backgroundTaskReminderUpdate([initial, iteration], tasks, policy)!;
  expect(backgroundTaskReminderUpdate([reminder, iteration], tasks, policy)).toBeUndefined();
  expect(
    backgroundTaskReminderUpdate([reminder, iteration, iteration], tasks, policy),
  ).toBeDefined();
  const check = {
    role: 'toolResult',
    toolName: 'run_code',
    nestedCalls: { calls: [{ name: 'task_list', status: 'ok' }] },
  } as AgentMessage;
  expect(backgroundTaskReminderUpdate([reminder, check, iteration], tasks, policy)).toBeDefined();
});
