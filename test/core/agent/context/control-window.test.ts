import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { consolidateUpdates } from '../../../../src/core/agent/context/control-window';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';
import {
  projectSnapshot,
  scriptCatalogUpdate,
} from '../../../../src/core/agent/context/request-prefix';

const usage = { tokens: 500, window: 8192, inputLimit: 4096 };
const user = (content: string) => ({ role: 'user' as const, timestamp: 1, content });

it('rebuilds a complete live context at the pressure boundary and keeps subsequent requests append-only', () => {
  const policy = 'keep current approval rules';
  const background = 'old personal data'.repeat(160);
  const objective = 'latest objective';
  const round = 'current round';
  const earlier = { question_policy: policy, user_background: background, goal: 'old goal' };
  const current = { question_policy: policy, goal: objective };
  const baseline = runtimeContextUpdate([], earlier, usage)!;
  const source: AgentMessage[] = [baseline, user('correct the goal')];
  const update = runtimeContextUpdate(source, current, usage, round)!;
  source.push(update);
  const original = structuredClone(source);
  const compact = consolidateUpdates(source, 4096);
  expect(compact.messages).toHaveLength(2);
  expect(compact.messages[0]).toEqual(source[1]);
  expect(compact.rewrittenAt).toBe(compact.messages[1]);
  const restored = compact.messages[1]!;
  if (restored.role !== 'custom') throw Error('missing runtime state');
  for (const value of [objective, policy, round]) expect(restored.content).toContain(value);
  expect(restored.content).not.toContain(background);
  expect(runtimeContextUpdate(compact.messages, current, usage, round)).toBeUndefined();
  expect(consolidateUpdates(source, 128000).messages).toEqual(original);
  const next = { ...current, goal: 'revised' };
  const delta = runtimeContextUpdate(source, next, usage)!;
  const after = consolidateUpdates([...structuredClone(source), user('revise'), delta], 4096);
  expect(after.messages.slice(0, compact.messages.length)).toEqual(compact.messages);
  expect(runtimeContextUpdate(after.messages, next, usage)).toBeUndefined();
  expect(source).toEqual(original);
});

it('preserves unsuperseded policy, task and user data while reclaiming obsolete directory instructions', () => {
  const history: AgentMessage[] = [];
  const append = (text: string) => {
    const project = projectSnapshot(history, text)!;
    history.push({
      role: 'custom',
      customType: project.type,
      content: project.content,
      display: false,
      timestamp: 1,
      details: undefined,
    });
  };
  const retained: AgentMessage[] = [
    user('project request'),
    {
      role: 'custom',
      customType: 'delion-permissions',
      content: 'policy'.repeat(1000),
      details: { mode: 'full' },
      display: false,
      timestamp: 2,
    },
    {
      role: 'custom',
      customType: 'task-notice',
      content: 'result'.repeat(1000),
      details: {},
      display: false,
      timestamp: 3,
    },
  ];
  append('stale'.repeat(800));
  history.push(...retained);
  append('current');
  const first = consolidateUpdates(history, 4096);
  expect(first.messages).toEqual([...retained, history.at(-1)]);
  expect(projectSnapshot(first.messages, 'current')).toBeUndefined();
  append('');
  const removed = consolidateUpdates(history, 4096);
  expect(projectSnapshot(removed.messages, '')).toBeUndefined();
  expect(removed.messages.slice(0, first.messages.length)).toEqual(first.messages);
});

it('replays script catalog deltas as the latest full list without crossing summary boundaries', () => {
  const summary = {
    role: 'branchSummary' as const,
    fromId: 'old',
    timestamp: 2,
    summary: 'checkpoint',
  };
  const saved = Array.from({ length: 60 }, (_, i) => 'tools/project/script-' + i + '.ts');
  const history: AgentMessage[] = [];
  const add = (paths: string[]) => {
    const update = scriptCatalogUpdate(history, paths, 64000)!;
    history.push({
      role: 'custom',
      customType: update.type,
      content: update.content,
      display: false,
      timestamp: history.length,
      details: update.details,
    });
  };
  add(['earlier.ts']);
  history.push(summary);
  add(saved);
  for (let i = 0; i < 60; i++) {
    saved.shift();
    saved.push('next/' + i + '.ts');
    add(saved);
  }
  const immutable = structuredClone(history);
  const result = consolidateUpdates(history, 4096);
  expect(result.messages.length).toBeLessThan(history.length);
  expect(result.messages.slice(0, 2)).toEqual(history.slice(0, 2));
  expect(scriptCatalogUpdate(result.messages, saved, 64000)).toBeUndefined();
  for (const path of saved)
    expect(
      JSON.stringify(
        result.messages.map((message) => message.role === 'custom' && message.content),
      ),
    ).toContain(path);
  expect(history).toEqual(immutable);
});

it('does not recreate sections from a partial sequence cut by compaction', () => {
  const first = runtimeContextUpdate([], { goal: 'prior', docs: 'removed' }, usage)!;
  const delta = runtimeContextUpdate([first], { goal: 'A'.repeat(6000), docs: 'removed' }, usage)!;
  const second = runtimeContextUpdate([first, delta], { goal: 'new', docs: 'removed' }, usage)!;
  const source: AgentMessage[] = [
    first,
    { role: 'compactionSummary', summary: 'state', timestamp: 2, tokensBefore: 10000 },
    delta,
    second,
  ];
  const projected = consolidateUpdates(source, 4096);
  expect(projected.messages).toEqual(source);
  const rebuilt = runtimeContextUpdate(projected.messages, { goal: 'new' }, usage);
  expect(rebuilt?.details.full).toBe(true);
  expect(rebuilt?.details.sections).toEqual({ goal: 'new' });
});
