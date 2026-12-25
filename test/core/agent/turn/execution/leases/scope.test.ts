import { it, expect, vi } from 'vitest';
import { TurnLeases } from '../../../../../../src/core/agent/turn/execution/leases/scope';
import { HookCycles } from '../../../../../../src/core/agent/turn/execution/leases/hook-cycle';
it('releases in reverse order, isolates failed cleanups and rejects reentrant work', () => {
  const leases = new TurnLeases({ session: 's' }, { active: 2, perKind: { approval: 1 } });
  const approved = leases.acquire('approval')!;
  expect(leases.acquire('approval')).toBeUndefined();
  const delivery = leases.acquire('delivery')!;
  const history: string[] = [];
  approved.onClose(() => history.push('first'));
  delivery.onClose(() => history.push('second'));
  delivery.onClose(() => {
    expect(leases.acquire('hook')).toBeUndefined();
    throw Error('cleanup');
  });
  leases.close();
  expect(history).toEqual(['second', 'first']);
  expect(leases.snapshot()).toMatchObject({
    active: 0,
    accepted: 2,
    rejected: 2,
    cleanupFailures: 1,
  });
  expect(approved.current()).toBe(false);
  expect(delivery.signal.aborted).toBe(true);
});
it('frees cancelled slots without requiring a late operation to settle', () => {
  const leases = new TurnLeases({ session: 's' }, { active: 1, perKind: {} });
  const parent = new AbortController();
  const lease = leases.acquire('approval', parent.signal)!;
  const cleanup = vi.fn();
  lease.onClose(cleanup);
  parent.abort();
  const replacement = leases.acquire('approval');
  expect(replacement?.current()).toBe(true);
  expect(lease.close()).toBe(false);
  leases.close();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(leases.snapshot().cancelled.approval).toBe(2);
});
it('separates admission and terminal hook work across new turn ids and controller replacement', () => {
  const cycles = new HookCycles();
  const session = new AbortController();
  const old = cycles.open('s', 'a', session.signal, 'PermissionRequest')!;
  const next = cycles.open('s', 'b', session.signal, 'SessionStart')!;
  expect(old.signal.aborted).toBe(true);
  expect(old.current()).toBe(false);
  expect(next.current()).toBe(true);
  cycles.finish();
  expect(next.signal.aborted).toBe(true);
  const end = cycles.open('s', 'b', new AbortController().signal, 'SessionEnd')!;
  expect(end.current()).toBe(true);
  end.close();
});
