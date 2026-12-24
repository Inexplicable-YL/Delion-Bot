import { expect, it, vi } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Usage } from '@earendil-works/pi-ai';
import {
  historySegments,
  rebuildHandoff,
  SegmentPreview,
  combinedUsage,
} from '../../../../src/core/agent/context/compaction-segments';
import { projectionCost } from '../../../../src/core/agent/context/text-cost';
import { summaryFilesCheck } from '../../../../src/core/agent/context/summary-fidelity';

const user = (content: string): AgentMessage => ({ role: 'user', content, timestamp: 1 });
const usage: Usage = {
  input: 3,
  output: 2,
  totalTokens: 5,
  cacheRead: 0,
  cacheWrite: 0,
  cost: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0, total: 2 },
};

it('preserves complete exchanges across segments including parallel tool results', () => {
  const first = [
    user('original'),
    { role: 'assistant', content: [] },
    { role: 'toolResult', toolCallId: 'a' },
    { role: 'toolResult', toolCallId: 'b' },
  ] as AgentMessage[];
  const last = user('continue');
  expect(historySegments([...first, last], 2, () => 1)).toEqual([first, [last]]);
});

it('reuses an in-flight prefix only on the same route and unchanged history', async () => {
  const preview = new SegmentPreview();
  const generate = vi.fn(async () => ({ text: 'summary', usage }));
  const signal = AbortSignal.timeout(10000);
  const messages = [user('a')];
  preview.start('route', messages, generate);
  preview.start('route', [...messages, user('b')], generate);
  const cached = await preview.take('route', [...messages, user('b')], signal);
  expect(cached).toMatchObject({ length: 1, value: { text: 'summary' } });
  expect(generate).toHaveBeenCalledTimes(1);
  preview.start('route', messages, generate);
  expect(await preview.take('route', [user('edit')], signal)).toBeUndefined();
  preview.start('route', messages, generate);
  expect(await preview.take('other', messages, signal)).toBeUndefined();
  expect(combinedUsage([usage, usage])).toMatchObject({ totalTokens: 10, cost: { total: 4 } });
  expect(usage.totalTokens).toBe(5);
});

it('backs off a failed segment and keeps earlier constraints across bounded rebuilds', async () => {
  const preview = new SegmentPreview();
  const fail = vi.fn(async () => {
    throw new Error('offline');
  });
  const messages = [user('original')];
  preview.start('route', messages, fail);
  await preview.take('route', messages, AbortSignal.timeout(10000));
  preview.start('route', messages, fail);
  await Promise.resolve();
  expect(fail).toHaveBeenCalledTimes(1);
  let result = rebuildHandoff(
    undefined,
    undefined,
    [{ summary: 'setup', request: 'keep local' }],
    '',
    8000,
    'm',
  );
  for (let i = 0; i < 12; i++)
    result = rebuildHandoff(
      result.summary,
      result,
      [{ summary: 'part ' + i + ' abc'.repeat(300), request: 'request ' + i }],
      'verify current status',
      8000,
      'm',
    );
  expect(result.summary).toContain('keep local');
  expect(result.summary).toContain('verify current status');
  expect(projectionCost(result.summary, 'm')).toBeLessThanOrEqual(2000);
});

it('renders recorded files into handoff file lists', () => {
  const result = rebuildHandoff(
    'old summary',
    { segments: [{ summary: 'old', request: '' }] },
    [{ summary: 'new', request: '' }],
    'verify current status',
    8000,
    'm',
    { readFiles: ['legacy.ts', 'src/a.ts', 'shared.ts'], modifiedFiles: ['shared.ts', 'src/c.ts'] },
  );
  expect(result.readFiles).toEqual(['legacy.ts', 'src/a.ts']);
  expect(result.modifiedFiles).toEqual(['shared.ts', 'src/c.ts']);
  expect(result.summary).toContain('<read-files>\nlegacy.ts\nsrc/a.ts\n</read-files>');
  expect(result.summary).toContain('<modified-files>\nshared.ts\nsrc/c.ts\n</modified-files>');
  expect(summaryFilesCheck(result.summary, result).discrepancies).toEqual([]);
  expect(projectionCost(result.summary, 'm')).toBeLessThanOrEqual(2000);
});

it('keeps conversation summaries when recorded files exceed the handoff budget', () => {
  const modifiedFiles = Array.from({ length: 400 }, (_, i) => 'src/modules/feature-' + i + '.ts');
  const result = rebuildHandoff(
    undefined,
    undefined,
    [{ summary: 'The parser drops nested comments.', request: '' }],
    'verify current status',
    8000,
    'm',
    { readFiles: [], modifiedFiles },
  );
  expect(result.summary).toContain('The parser drops nested comments.');
  expect(result.summary).toContain('verify current status');
  expect(result.summary).toContain('</modified-files>');
  expect(result.modifiedFiles).toHaveLength(400);
  expect(projectionCost(result.summary, 'm')).toBeLessThanOrEqual(2000);
});

it('replaces file lists carried by a summary fallback', () => {
  const result = rebuildHandoff(
    'Handoff notes.\n\n<read-files>\nold.ts\n</read-files>\n\n<modified-files>\nm.ts\n</modified-files>',
    undefined,
    [{ summary: 'new', request: '' }],
    'verify current status',
    8000,
    'm',
    { readFiles: ['new.ts', 'old.ts'], modifiedFiles: ['m.ts', 'm2.ts'] },
  );
  expect(result.readFiles).toEqual(['new.ts', 'old.ts']);
  expect(result.modifiedFiles).toEqual(['m.ts', 'm2.ts']);
  expect(result.summary).toContain('Handoff notes.');
  expect(result.summary).toContain('<read-files>\nnew.ts\nold.ts\n</read-files>');
  expect(result.summary).toContain('<modified-files>\nm.ts\nm2.ts\n</modified-files>');
  expect(result.summary.match(/<read-files>/g)).toHaveLength(1);
  expect(result.summary.match(/<modified-files>/g)).toHaveLength(1);
});
