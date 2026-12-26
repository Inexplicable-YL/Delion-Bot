import { it, expect, vi } from 'vitest';
import { ProgramImages } from '../../../../../../src/core/agent/turn/execution/program/image-delivery';
import { ProgramReceipts } from '../../../../../../src/core/agent/turn/execution/program/receipts';
import {
  inspectChildResult,
  childValue,
} from '../../../../../../src/core/agent/turn/execution/program/child-result';
function sample() {
  return {
    toolCall: { id: 'a', name: 'read' },
    durationMs: 2,
    isError: false,
    result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { title: 'one' } },
  };
}
const image = (data: string) => ({ type: 'image' as const, mimeType: 'image/png', data });
it('isolates JSON delivery and preserves accompanying evidence', () => {
  const raw = sample();
  const result = inspectChildResult(raw, 'read');
  raw.result.structuredContent.title = 'other';
  expect(childValue(result, 'read')).toMatchObject({
    data: { title: 'one' },
    accompanyingText: 'ok',
  });
  expect(() => inspectChildResult(raw, 'write')).toThrow(/identity/);
});
it('rejects accessor results and cyclic child values without evaluating them', () => {
  const value = sample();
  const get = vi.fn();
  Object.defineProperty(value.result.content[0]!, 'text', { get });
  expect(() => inspectChildResult(value, 'read')).toThrow();
  expect(get).not.toHaveBeenCalled();
  const other = sample();
  Object.assign(other.result.structuredContent, { nested: other.result.structuredContent });
  expect(() => inspectChildResult(other, 'read')).toThrow(/structured/);
});
it('reserves each runtime identity once and rejects late callbacks before commit', () => {
  const controller = new AbortController();
  const receipts = new ProgramReceipts(controller.signal);
  const a = receipts.start(1, 0);
  const b = receipts.start(2, 1);
  a.receive(sample(), 'read');
  expect(() => b.receive(sample(), 'read')).toThrow(/identity/);
  b.deliver(true);
  expect(receipts.complete).toBe(false);
  controller.abort();
  expect(() => a.deliver(false)).toThrow();
  expect(receipts.complete).toBe(false);
});
it('selects by dispatch order, enforces the byte limit and accounts for images queued during execution', () => {
  let queued = 0;
  const images = new ProgramImages({
    supported: true,
    perMessage: 3,
    perRequest: 3,
    existing: () => 1,
    queued: () => queued,
    byteLimit: 8,
  });
  images.add(3, [image('3333')]);
  images.add(1, [image('1111')]);
  images.add(2, [image('2222')]);
  expect(images.materialize().content.slice(0, 2)).toEqual([image('1111'), image('2222')]);
  queued++;
  const output = images.materialize();
  expect(output.content[0]).toEqual(image('1111'));
  expect(output.metrics).toMatchObject({ omitted: 2, bytes: 4, peakBytes: 8 });
});

it('allows sequential runtime id reuse without losing the first result or accepting two completions', () => {
  const receipts = new ProgramReceipts(new AbortController().signal);
  const first = receipts.start(1, 0);
  const one = first.receive(sample(), 'read');
  first.deliver(false);
  const second = receipts.start(2, 1);
  const two = second.receive(sample(), 'read');
  expect(two.id).not.toBe(one.id);
  expect(() => first.deliver(false)).toThrow();
  second.deliver(false);
  expect(receipts.complete).toBe(true);
});
