import { it, expect, vi } from 'vitest';
import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { ResultDelivery } from '../../../../../../src/core/agent/turn/execution/results/delivery';
function call() {
  return { toolName: 'read', toolCallId: 'same', input: { path: 'same-file' } };
}
function result(request: ReturnType<typeof call>): ToolResultEvent {
  return {
    type: 'tool_result',
    ...request,
    content: [{ type: 'text', text: 'ok' }],
    details: {},
    isError: false,
  };
}
function fixture() {
  const controller = new AbortController();
  const read = vi.fn();
  const after = vi.fn(async (_id: string) => {});
  const retire = vi.fn();
  const project = vi.fn(async (_event: ToolResultEvent, _signal: AbortSignal) => undefined);
  const delivery = new ResultDelivery({
    read,
    after,
    project,
    retire,
    revision: () => controller.signal,
    invalidate: vi.fn(),
  });
  return { controller, delivery, after, retire, project, read };
}
it('keeps a late result from closing a new call with the same id and arguments', async () => {
  const f = fixture();
  const first = call();
  await f.delivery.review(first, async () => undefined);
  f.delivery.reset();
  const second = call();
  await f.delivery.review(second, async () => undefined);
  await f.delivery.accept(result(first));
  await f.delivery.accept(result(call()));
  expect(f.retire).not.toHaveBeenCalled();
  await f.delivery.accept(result(second));
  await f.delivery.accept(result(second));
  expect(f.retire).toHaveBeenCalledOnce();
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.project).toHaveBeenCalledOnce();
});
it('revokes pending hook projections before publishing a read receipt', async () => {
  const f = fixture();
  const pending = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<AbortSignal>();
  f.project.mockImplementationOnce(async (_, signal) => {
    started.resolve(signal);
    return pending.promise;
  });
  const req = call();
  await f.delivery.review(req, async () => undefined);
  const waiting = f.delivery.accept(result(req));
  const signal = await started.promise;
  f.delivery.reset();
  expect(signal.aborted).toBe(true);
  await waiting;
  pending.resolve(undefined);
  expect(f.read).not.toHaveBeenCalled();
});
it('does not convert blocked, revoked or mismatched operations into successful reads', async () => {
  const f = fixture();
  const blocked = call();
  await f.delivery.review(blocked, async () => ({ block: true, reason: 'blocked' }));
  await f.delivery.accept(result(blocked));
  expect(f.after).not.toHaveBeenCalled();
  await f.delivery.accept({ ...result(blocked), isError: true });
  expect(f.after).toHaveBeenCalledOnce();
  f.delivery.reset();
  const next = call();
  await f.delivery.review(next, async () => undefined);
  await f.delivery.accept({ ...result(next), toolName: 'edit' });
  f.controller.abort();
  await f.delivery.accept(result(next));
  expect(f.read).not.toHaveBeenCalled();
  expect(f.after).toHaveBeenCalledOnce();
});

it('ignores argument mutation after approval even with a matching object identity', async () => {
  const f = fixture();
  const request = call();
  await f.delivery.review(request, async () => undefined);
  request.input.path = 'unexpected';
  await f.delivery.accept(result(request));
  expect(f.read).not.toHaveBeenCalled();
  expect(f.retire).not.toHaveBeenCalled();
  request.input.path = 'same-file';
  await f.delivery.accept(result(request));
  expect(f.read).toHaveBeenCalledWith('same-file');
});
it('delivers an error result after executed records rewritten arguments', async () => {
  const f = fixture();
  const request = call();
  await f.delivery.review(request, async () => undefined);
  request.input.path = 'rewritten';
  f.delivery.executed('same', request.input);
  await f.delivery.accept({ ...result(request), isError: true });
  expect(f.retire).toHaveBeenCalledOnce();
  expect(f.after).toHaveBeenCalledOnce();
  expect(f.project).toHaveBeenCalledOnce();
  expect(f.read).not.toHaveBeenCalled();
});
