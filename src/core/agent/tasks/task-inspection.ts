import { open, type FileHandle } from 'node:fs/promises';
import { logPage, replyPage, tailPage, taskPageBytes, type PageBudget } from './task-log';

export interface TaskInspection {
  tail?: boolean;
  matched?: boolean;
  nextMatchOffset?: number;
  resumeOffset?: number;
}

async function findMatches(
  source: FileHandle | Buffer,
  size: number,
  offset: number,
  needle: Buffer,
  signal?: AbortSignal,
) {
  const hits: number[] = [];
  const buffer = Buffer.isBuffer(source)
    ? source
    : Buffer.allocUnsafe(Math.min(size - offset, 256 * 1024));
  let position = offset;
  let carry = 0;
  while (position < size) {
    signal?.throwIfAborted();
    const base = position - carry;
    let chunk: Buffer;
    if (Buffer.isBuffer(source)) {
      chunk = source.subarray(position);
      position = size;
    } else {
      const length = Math.min(buffer.length - carry, size - position);
      const { bytesRead } = await source.read(buffer, carry, length, position);
      signal?.throwIfAborted();
      if (!bytesRead) break;
      position += bytesRead;
      chunk = buffer.subarray(0, carry + bytesRead);
    }
    let from = 0;
    while (hits.length < 2) {
      const index = chunk.indexOf(needle, from);
      if (index === -1) break;
      hits.push(base + index);
      from = index + needle.length;
    }
    if (hits.length === 2 || position === size) break;
    carry = Math.min(chunk.length - from, needle.length - 1);
    chunk.copy(buffer, 0, chunk.length - carry);
  }
  return hits;
}

export async function inspectTaskPage(
  input: string | Buffer,
  params: { offset?: number; limit?: number; query?: string; signal?: AbortSignal },
  growing: boolean,
  budget: PageBudget,
) {
  const { signal, offset, limit = taskPageBytes, query } = params;
  signal?.throwIfAborted();
  await using file = typeof input === 'string' ? await open(input, 'r') : undefined;
  const source = typeof input === 'string' ? file! : input;
  const size = Buffer.isBuffer(source) ? source.length : (await source.stat()).size;
  signal?.throwIfAborted();
  if (query === undefined) {
    const page = tailPage(
      Buffer.isBuffer(source) ? source : source.fd,
      size,
      offset,
      limit,
      growing,
      budget,
    );
    return { page, inspection: { tail: true } };
  }
  const needle = Buffer.from(query);
  const start = Math.min(size, offset ?? 0);
  const [hit, nextMatchOffset] = await findMatches(source, size, start, needle, signal);
  const inspection: TaskInspection = { matched: hit !== undefined };
  if (nextMatchOffset !== undefined) inspection.nextMatchOffset = nextMatchOffset;
  else if (growing)
    inspection.resumeOffset = Math.max(
      hit === undefined ? start : hit + needle.length,
      size - needle.length + 1,
    );
  const page = Buffer.isBuffer(source)
    ? replyPage(source, hit ?? size, limit, budget)
    : logPage(source.fd, size, hit ?? size, limit, growing, budget);
  return { page, inspection };
}
