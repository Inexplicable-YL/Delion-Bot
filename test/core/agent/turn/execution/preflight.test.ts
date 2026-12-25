import { expect, it, vi } from 'vitest';
import { ToolAdmission } from '../../../../../src/core/agent/turn/execution/admission';
import { ToolPreflight } from '../../../../../src/core/agent/turn/execution/preflight';
const request = { toolCallId: 'same', toolName: 'read', input: { path: 'original' } };
function setup() {
  const controller = new AbortController();
  const catalog = {
    epoch: 0,
    signal: controller.signal,
    ptc: false,
    canDispatch: () => true,
    canBind: () => true,
  };
  const admission = new ToolAdmission(catalog);
  const deny = vi.fn();
  return { admission, controller, deny, catalog, checkEdit: () => undefined, wrapped: () => true };
}
it('releases a stuck preflight without letting a late approval alter a new ticket', async () => {
  const env = setup();
  const review = Promise.withResolvers<undefined>();
  let signal: AbortSignal | undefined;
  const gate = new ToolPreflight({
    ...env,
    inspect: async (_call, _info, current) => {
      signal = current;
      return review.promise;
    },
  });
  const old = gate.review(request, () => undefined);
  env.admission.reset();
  expect(signal?.aborted).toBe(true);
  const next = { ...request, input: { path: 'next' } };
  expect(env.admission.reserve(next)).toBeUndefined();
  expect(env.admission.admit(next.toolCallId)).toBeUndefined();
  expect(await old).toMatchObject({ block: true });
  review.resolve(undefined);
  expect(env.deny).not.toHaveBeenCalled();
  expect(env.admission.start(next.toolCallId, 'read', next.input)?.input).toEqual(next.input);
});
it('checks live mode after asynchronous host approval even for unwrapped tools', async () => {
  const env = setup();
  const gate = new ToolPreflight({
    ...env,
    wrapped: () => false,
    before: async () => {
      env.catalog.canDispatch = () => false;
      return;
    },
  });
  expect(await gate.review(request, () => undefined)).toMatchObject({ block: true });
  expect(env.deny).toHaveBeenCalledOnce();
  expect(env.admission.start('same', 'read')).toBeUndefined();
});
it('closes a reservation when a hook throws and never reuses the id in the same turn', async () => {
  const env = setup();
  const gate = new ToolPreflight({
    ...env,
    inspect: async () => {
      throw Error('hook error');
    },
  });
  await expect(gate.review(request, () => undefined)).rejects.toThrow('hook error');
  expect(env.admission.admit('same')).toContain('expired');
  expect(env.admission.reserve(request)).toContain('Duplicate');
});
it('cancels waiting hooks on capability revocation without waiting for their return', async () => {
  const env = setup();
  const gate = new ToolPreflight({ ...env, inspect: async () => new Promise(() => {}) });
  const review = gate.review(request, () => undefined);
  env.controller.abort();
  expect(await review).toMatchObject({ block: true });
  expect(env.admission.start('same', 'read')).toBeUndefined();
});
