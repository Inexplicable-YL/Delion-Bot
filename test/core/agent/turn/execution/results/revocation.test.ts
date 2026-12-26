import { it, expect, vi } from 'vitest';
import { SessionHooks } from '../../../../../../src/core/agent/hooks/runner';
import {
  hookApproval,
  withToolOperation,
  type ToolOperation,
} from '../../../../../../src/core/agent/hooks/permissions';
import type { ApprovalRequest } from '../../../../../../src/core/ports';
vi.mock('../../../../../../src/core/agent/hooks/audit', () => ({ auditEntries: () => [] }));
function fixture() {
  const session = new AbortController();
  const lease = new AbortController();
  const start = Promise.withResolvers<void>();
  const response = Promise.withResolvers<{
    authorization: { runId: string };
    permissionChanges: [];
  }>();
  const updatePermissions = vi.fn();
  const state = {
    currentTurn: 'one',
    currentPrompt: 'prompt',
    signal: session.signal,
    sessionId: 's',
    permissionPolicy: () => undefined,
    permits: () => true,
    updatePermissions,
    emit: async () => {
      start.resolve();
      return response.promise;
    },
  };
  const operation: ToolOperation = {
    hooks: Object.create(
      SessionHooks.prototype,
      Object.getOwnPropertyDescriptors(state),
    ) as SessionHooks,
    reviewSignal: lease.signal,
    id: 'nested',
    name: 'read',
    input: { path: 'a' },
    turn: state.currentTurn,
    promptId: state.currentPrompt,
  };
  Object.defineProperties(operation.hooks, {
    currentTurn: { get: () => state.currentTurn },
    currentPrompt: { get: () => state.currentPrompt },
  });
  const request = {
    kind: 'tool',
    title: 'read',
    fields: [],
    session: 's',
    signal: new AbortController().signal,
    grant: { keys: ['file'], label: 'read' },
  } as Extract<ApprovalRequest, { kind: 'tool' }>;
  const ask = () => hookApproval(request, operation.hooks, true);
  const review = () => withToolOperation(operation, ask);
  const resolve = () =>
    response.resolve({ authorization: { runId: 'hook' }, permissionChanges: [] });
  return { state, operation, lease, ask, review, resolve, start: start.promise, updatePermissions };
}
it.each(['lease', 'turn', 'prompt', 'arguments'])(
  'rejects late authorizations after %s changes',
  async (change) => {
    const f = fixture();
    const result = f.review();
    await f.start;
    switch (change) {
      case 'lease':
        f.lease.abort();
        break;
      case 'turn':
        f.state.currentTurn = 'two';
        break;
      case 'prompt':
        f.state.currentPrompt = 'other';
        break;
      case 'arguments':
        f.operation.input.path = 'b';
        break;
    }
    f.resolve();
    expect(await result).toMatchObject({ approved: false, reason: 'cancelled' });
    expect(f.updatePermissions).not.toHaveBeenCalled();
  },
);
it('does not let a detached callback approve a new attempt', async () => {
  const f = fixture();
  const gate = Promise.withResolvers<void>();
  let late: ReturnType<typeof f.ask> | undefined;
  await withToolOperation(f.operation, async () => {
    late = gate.promise.then(f.ask);
  });
  gate.resolve();
  f.resolve();
  expect(await late).toMatchObject({ approved: false, reason: 'cancelled' });
  expect(f.updatePermissions).not.toHaveBeenCalled();
  expect(await f.review()).toMatchObject({ approved: true });
  expect(f.updatePermissions).toHaveBeenCalledOnce();
});
