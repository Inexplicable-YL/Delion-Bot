import { expect, it, vi } from 'vitest';
import { StreamTermination } from '../../../../../../src/core/agent/turn/execution/delivery/termination';
it('arbitrates reentrant aborts and releases a steering listener registered after interruption', () => {
  const parent = new AbortController();
  const controller = new AbortController();
  const deliver = vi.fn();
  const dispose = vi.fn(() => parent.abort());
  const release = vi.fn();
  const owner = new StreamTermination({
    signal: parent.signal,
    controller,
    cancel: () => owner.end('cancelled', deliver),
    dispose,
  });
  owner.listen();
  owner.end('steered', deliver);
  owner.attach(release);
  owner.end('event', deliver);
  owner.finish();
  owner.finish();
  expect(deliver).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(controller.signal.aborted).toBe(true);
});
it('still delivers a final message when a release callback throws', () => {
  const controller = new AbortController();
  const deliver = vi.fn();
  const owner = new StreamTermination({ controller, cancel: vi.fn(), dispose: vi.fn() });
  owner.attach(() => {
    throw Error('listener');
  });
  owner.end('result', deliver);
  owner.finish();
  expect(deliver).toHaveBeenCalledOnce();
});
