import { expect, it } from 'vitest';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { DeliveryComparison } from '../../../../../../src/core/agent/turn/execution/delivery/reconciliation';
import { DeltaEvidence } from '../../../../../../src/core/agent/turn/execution/delivery/digest';
it('accounts for a split surrogate as one encoded character and keeps message text out of reports', () => {
  const stream = new DeltaEvidence();
  stream.append('first\ud83d');
  stream.append('\ude00last');
  expect(stream.compare('first\ud83d\ude00last')).toBe('equal');
  expect(stream.snapshot()).toMatchObject({ bytes: 13, joinedSurrogates: 1 });
  expect(JSON.stringify(stream.snapshot())).not.toContain('first');
});
it('distinguishes a terminal rewrite from a result-only block and an abandoned call', () => {
  const track = new DeliveryComparison(4096);
  const partial: AssistantMessage = {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'test',
    model: 'm',
    timestamp: 1,
    content: [],
    stopReason: 'pending',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  track.observe({ type: 'text_delta', delta: 'secret', partial, contentIndex: 0 }, false);
  track.observe({ type: 'toolcall_start', contentIndex: 2, partial }, false);
  track.finish(
    {
      ...partial,
      stopReason: 'stop',
      content: [
        { type: 'text', text: 'edited' },
        { type: 'text', text: 'final' },
      ],
    },
    'result',
  );
  const report = track.snapshot();
  expect(report).toMatchObject({
    mismatches: 2,
    via: 'result',
    text: { changed: 1, terminalOnly: 1 },
    calls: { missing: 1 },
  });
  expect(JSON.stringify(report)).not.toContain('secret');
});
