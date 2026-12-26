import { expect, it, vi } from 'vitest';
import {
  ProgramScheduler,
  type ChildRequest,
} from '../../../../../../src/core/agent/turn/execution/program/scheduler';
import { ProgramMessages } from '../../../../../../src/core/agent/turn/execution/program/messages';
const call = (requestId: number, name = 'read') => ({ requestId, name, args: '{}' });
function fixture() {
  const controller = new AbortController();
  const order: number[] = [];
  const refused = vi.fn();
  const failed = vi.fn();
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<void>>>();
  async function execute(request: ChildRequest): Promise<void> {
    const { requestId: id } = request;
    order.push(id);
    scheduler.markDispatched(request);
    const wait = Promise.withResolvers<void>();
    pending.set(id, wait);
    await wait.promise;
    scheduler.deliver(id, () => {});
  }
  const scheduler = new ProgramScheduler({
    execute,
    failed,
    refused,
    slots: 2,
    maxCalls: 5,
    parallel: new Set(['read']),
    signal: controller.signal,
  });
  return { scheduler, pending, order, refused, failed, controller };
}
it('preserves the write barrier across batches and refills slots on completion', async () => {
  const { scheduler, pending, order, refused } = fixture();
  scheduler.submit([call(1), call(2), call(3)]);
  scheduler.submit([call(4, 'write'), call(5), call(6)]);
  await vi.waitFor(() => expect(order).toEqual([1, 2]));
  expect(refused).toHaveBeenCalledWith(6);
  pending.get(2)?.resolve();
  await vi.waitFor(() => expect(order).toEqual([1, 2, 3]));
  pending.get(3)?.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  expect(order).toEqual([1, 2, 3]);
  pending.get(1)?.resolve();
  await vi.waitFor(() => expect(order).toEqual([1, 2, 3, 4]));
  pending.get(4)?.resolve();
  await vi.waitFor(() => expect(order).toEqual([1, 2, 3, 4, 5]));
  pending.get(5)?.resolve();
  await vi.waitFor(() => expect(scheduler.incomplete).toBe(false));
  expect(scheduler.snapshot()).toMatchObject({
    peakParallel: 2,
    refused: 1,
    delivered: 5,
    serial: 1,
  });
  expect(await scheduler.drain(10)).toBe(true);
});
it('drops obsolete deliveries after abort and never starts a queued mutation', async () => {
  const { scheduler, pending, controller, order } = fixture();
  scheduler.submit([call(1), call(2, 'write')]);
  await vi.waitFor(() => expect(order).toEqual([1]));
  controller.abort();
  expect(scheduler.pending).toEqual([{ requestId: 2, name: 'write' }]);
  expect(scheduler.startedCalls([1, 2])).toEqual([{ requestId: 1, name: 'read' }]);
  pending.get(1)?.resolve();
  await scheduler.drain(100);
  expect(order).toEqual([1]);
  expect(scheduler.snapshot()).toMatchObject({ delivered: 0, stale: 1 });
});
it('rejects a malformed batch before dispatching its valid prefix', () => {
  const { scheduler } = fixture();
  expect(() => scheduler.submit([call(1), call(1)])).toThrow(/identity/);
  expect(scheduler.snapshot().admitted).toBe(0);
});
it('fails closed on an incomplete child before dispatching dependent writes', async () => {
  const { scheduler, pending, failed, order } = fixture();
  scheduler.submit([call(1), call(2, 'write')]);
  await vi.waitFor(() => expect(order).toEqual([1]));
  pending.get(1)?.reject(new Error('connection lost'));
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
  expect(scheduler.waiting).toBe(1);
  expect(order).toEqual([1]);
});
it('checks frame identity, bindings, storage and terminal state at the worker boundary', () => {
  const codec = new ProgramMessages(['read'], 8);
  const decode = (value: unknown) => codec.decode(value, (id) => id === 1);
  expect(() => decode({ calls: [call(1), call(2, 'write')] })).toThrow(/binding/);
  expect(decode({ calls: [call(1)] })).toEqual({ calls: [call(1)] });
  expect(() => decode({ calls: [call(1)] })).toThrow(/identity/);
  expect(() =>
    decode({ text: 'bad', isError: false, unawaited: { pending: [1], unsent: [] } }),
  ).toThrow(/result/);
  expect(() =>
    decode({
      text: 'bad',
      isError: false,
      saved: new Map([['a', { json: '[', description: '' }]]),
    }),
  ).toThrow(/storage/);
  expect(() =>
    decode({
      text: 'bad',
      isError: true,
      unawaited: { pending: [1], unsent: [{ requestId: 1, name: 'read' }] },
    }),
  ).toThrow(/pending/);
  expect(decode({ text: 'ok', isError: false })).toMatchObject({ text: 'ok' });
  expect(() => decode({ calls: [call(2)] })).toThrow(/frame/);
});
