import { it, expect, vi } from 'vitest';
import { ProviderSource } from '../../../../../src/core/agent/turn/provider/source';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
function stalled() {
  const close = vi.fn(async () => {
    throw new Error('already closed');
  });
  return {
    close,
    result: () => new Promise<AssistantMessage>(() => {}),
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<AssistantMessageEvent>>(() => {}),
      return: close,
    }),
  };
}
it('releases a connection that arrived after the consumer cancelled', async () => {
  const source = stalled();
  const opening = Promise.withResolvers<typeof source>();
  const parent = new AbortController();
  const lease = new ProviderSource(parent.signal);
  const result = lease.open(() => opening.promise);
  parent.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  lease.close();
  opening.resolve(source);
  await vi.waitFor(() => expect(source.close).toHaveBeenCalledOnce());
});
it('cancels one physical request and releases a stuck iterator without aborting the retry', async () => {
  const parent = new AbortController();
  const source = stalled();
  const lease = new ProviderSource(parent.signal);
  await lease.open(() => source);
  const pending = lease.next();
  lease.close();
  lease.close();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(parent.signal.aborted).toBe(false);
  expect(source.close).toHaveBeenCalledOnce();
});
