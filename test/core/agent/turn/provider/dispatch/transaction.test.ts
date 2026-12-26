import { expect, it, vi } from 'vitest';
import type { Api, Model } from '@earendil-works/pi-ai';
import { ProviderDispatch } from '../../../../../../src/core/agent/turn/provider/dispatch/transaction';
function create(hook?: () => Promise<unknown>) {
  const controller = new AbortController();
  const model = {
    api: 'anthropic-messages',
    id: 'model',
    provider: 'provider',
    baseUrl: 'https://example.org',
  } as Model<Api>;
  const capture = vi.fn();
  const response = vi.fn();
  const dispatch = new ProviderDispatch({
    model,
    signal: controller.signal,
    capture,
    response,
    callbacks: { onPayload: hook },
  });
  return { model, dispatch, controller, capture, response };
}
it('cancels abandoned hooks without publishing a late replacement', async () => {
  const hold = Promise.withResolvers<string>();
  const f = create(() => hold.promise);
  const pending = f.dispatch.onPayload({}, f.model);
  await Promise.resolve();
  f.controller.abort();
  await expect(pending).rejects.toThrow();
  hold.resolve('unused');
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.dispatch.snapshot().ownership.cancelled).toBe(1);
});
it('refuses concurrent mutations, route drift and replay after delivery', async () => {
  const hold = Promise.withResolvers<string>();
  const f = create(() => hold.promise);
  const pending = f.dispatch.onPayload({}, f.model);
  await expect(f.dispatch.onPayload({}, f.model)).rejects.toThrow('concurrent');
  f.model.baseUrl = 'https://other.invalid';
  hold.resolve('private');
  await expect(pending).rejects.toThrow('route');
  expect(f.capture).not.toHaveBeenCalled();
  const next = create();
  next.dispatch.delivered();
  await expect(next.dispatch.onPayload({}, next.model)).rejects.toThrow('late');
});
it('retains retry barriers across multiple headers without exposing values', async () => {
  const f = create();
  const initial = { status: 429, headers: { private: 'private-value' } };
  await f.dispatch.onResponse(initial, f.model);
  initial.status = 200;
  await f.dispatch.onResponse({ status: 400, headers: {} }, f.model);
  expect(f.response.mock.calls[0]?.[0].status).toBe(429);
  expect(f.dispatch.retryBlocked).toBe(true);
  expect(JSON.stringify(f.dispatch.snapshot())).not.toContain('private-value');
  f.dispatch.close();
  await f.dispatch.onResponse(initial, f.model);
  expect(f.response).toHaveBeenCalledTimes(2);
});
