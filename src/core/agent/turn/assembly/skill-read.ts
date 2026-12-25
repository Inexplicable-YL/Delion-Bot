import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
export const skillSizeLimit = 200000;
function sameRevision(before: BigIntStats, after: BigIntStats) {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.ctimeNs === after.ctimeNs &&
    before.mtimeNs === after.mtimeNs
  );
}
export async function readSkillFile(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    signal?.throwIfAborted();
    const original = await file.stat({ bigint: true });
    if (!original.isFile() || original.size > skillSizeLimit) return;
    const size = Number(original.size);
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const chunk = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!chunk.bytesRead) break;
      offset += chunk.bytesRead;
    }
    if (offset !== size) return;
    const current = await stat(path, { bigint: true });
    signal?.throwIfAborted();
    if (!sameRevision(original, current)) return;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
  } finally {
    await file.close();
  }
}
