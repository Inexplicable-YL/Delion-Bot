import { expect, it, vi } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { ContextRecovery } from '../../../../../../../src/core/agent/turn/runner/compaction/recovery/coordinator';
import { workspaceReads } from '../../../../../../../src/core/agent/turn/runner/compaction/recovery/reads';
function scope() {
  return {
    mode: 'full',
    route: 'default',
    budget: 8192,
    branch: [
      {
        id: 'summary',
        type: 'compaction',
        firstKeptEntryId: 'source',
        summary: 'prior',
        details: { modifiedFiles: [] },
      },
    ] as SessionEntry[],
  };
}
it('rejects results raced by permissions and does not reuse stale sections', async () => {
  const load = vi.fn(async () => ({ recovered_workspace: 'preview' }));
  const recovery = new ContextRecovery(load);
  const initial = scope();
  const current = { ...initial, mode: 'plan' };
  await expect(recovery.resolve(initial, () => current)).rejects.toThrow('target changed');
  const value = await recovery.resolve(initial, () => initial);
  value!.recovered_workspace = 'tampered';
  expect(await recovery.resolve(initial, () => initial)).toMatchObject({
    recovered_workspace: 'preview',
  });
  expect(load).toHaveBeenCalledTimes(2);
});
it('cancels a superseded branch without waiting for a hung reader', async () => {
  const initial = scope();
  const hold = Promise.withResolvers<Record<string, string>>();
  const load = vi
    .fn(async () => ({ recovered_workspace: 'fresh' }))
    .mockImplementationOnce(() => hold.promise.then(() => ({ recovered_workspace: 'stale' })));
  const recovery = new ContextRecovery(load);
  const pending = recovery.resolve(initial, () => initial);
  const next = recovery.resolve(initial, () => initial);
  await expect(pending).rejects.toThrow('superseded');
  await expect(next).resolves.toMatchObject({ recovered_workspace: 'fresh' });
  hold.resolve({});
});
it('retains target priority when concurrent reads complete out of order and one fails', async () => {
  const signal = new AbortController().signal;
  const head = Promise.withResolvers<string>();
  const last = Promise.withResolvers<void>();
  const reads = workspaceReads([1, 2, 3], { signal, concurrent: 2, perFileMs: 2000 }, async (i) => {
    if (i === 1) return head.promise;
    if (i === 2) throw Error('unavailable');
    last.resolve();
    return 'last';
  });
  await last.promise;
  head.resolve('first');
  expect(await reads).toEqual(['first', 'last']);
});
