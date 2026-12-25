import { expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { CompactionSources } from '../../../../../../src/core/agent/turn/runner/compaction/source';
import { SummaryCoverage } from '../../../../../../src/core/agent/turn/runner/compaction/coverage';
import { SegmentPreview } from '../../../../../../src/core/agent/context/compaction-segments';
function user(content: string): AgentMessage {
  return { role: 'user', content, timestamp: 1 };
}
function fixture() {
  const model = { provider: 'p', id: 'm', contextWindow: 4000 };
  const branch: SessionEntry[] = [
    { id: 'a', parentId: null, type: 'message', timestamp: 't', message: user('first') },
    { id: 'b', parentId: 'a', type: 'message', timestamp: 't', message: user('next') },
  ];
  const sources = new CompactionSources();
  const controller = new AbortController();
  const begin = () =>
    sources.begin({
      branch,
      readBranch: () => branch,
      model: () => model,
      signal: controller.signal,
    });
  return { begin, model, branch, controller, sources };
}
it('discards summaries after in-place edits, branch swaps or route changes', () => {
  const f = fixture();
  const lease = f.begin();
  expect(lease.valid('b')).toBe(true);
  expect(lease.changed('missing')).toBe('boundary');
  const first = f.branch[0]!;
  if (first.type !== 'message') throw Error();
  first.message = user('replacement');
  expect(lease.changed('b', true)).toBe('content');
  f.branch.pop();
  expect(lease.changed()).toBe('branch');
  f.model.contextWindow = 900;
  expect(lease.changed()).toBe('model');
});
it('revokes prior requests without letting stale completions clear a later compaction', () => {
  const f = fixture();
  const prior = f.begin();
  const next = f.begin();
  f.sources.end(prior);
  expect(prior.signal.aborted).toBe(true);
  expect(next.valid('a')).toBe(true);
  f.sources.clear();
  expect(next.signal.aborted).toBe(true);
});
it('rejects missing, reordered or modified groups and retains only counts and digests', () => {
  const messages = [user('private input'), user('next')];
  const summary = new SummaryCoverage(messages, 1);
  expect(() => summary.append(messages, false)).toThrow(/boundary/);
  expect(() => summary.append(messages.slice(1), true)).toThrow(/changed/);
  summary.append(messages.slice(0, 1), true);
  expect(() => summary.finish()).toThrow(/Incomplete/);
  summary.append(messages.slice(1), false);
  const coverage = summary.finish();
  expect(coverage.segments.map((s) => [s.start, s.end, s.preview])).toEqual([
    [0, 1, true],
    [1, 2, false],
  ]);
  expect(JSON.stringify(coverage)).not.toContain('private input');
  messages[0] = user('changed');
  expect(() => summary.finish()).toThrow(/obsolete/);
});
it('does not wait for a non-cooperative preview provider after cancellation', async () => {
  const preview = new SegmentPreview();
  const controller = new AbortController();
  const source = [user('message')];
  preview.start('route', source, () => new Promise(() => {}));
  const waiting = preview.take('route', source, controller.signal);
  controller.abort(Error('cancelled'));
  await expect(waiting).rejects.toThrow('cancelled');
});
