import { expect, it, vi } from 'vitest';
import { snapshotDiagnostics } from '../../../../../src/core/agent/turn/execution/output-diagnostics';
it('keeps provider diagnostics with absent optional fields without sharing mutable data', () => {
  const details = { count: 1 };
  const info = {
    type: 'retry',
    timestamp: 42,
    error: { message: 'error', code: undefined, stack: undefined, name: undefined },
    details,
  };
  const copy = snapshotDiagnostics([info]);
  details.count = 9;
  expect(copy).toEqual([
    { type: 'retry', timestamp: 42, error: { message: 'error' }, details: { count: 1 } },
  ]);
});
it('refuses diagnostic accessors, sparse lists and cumulative oversize records', () => {
  const get = vi.fn();
  const item = { type: 'event', timestamp: 1 };
  Object.defineProperty(item, 'details', { get });
  expect(() => snapshotDiagnostics([item])).toThrow(/invalid_metadata/);
  expect(get).not.toHaveBeenCalled();
  const sparse: unknown[] = [];
  sparse.length = 2;
  expect(() => snapshotDiagnostics(sparse)).toThrow(/invalid_metadata/);
  const large = { type: 'event', timestamp: 1, error: { message: 'a'.repeat(524288) } };
  expect(() => snapshotDiagnostics([large, large])).toThrow(/invalid_metadata/);
});
