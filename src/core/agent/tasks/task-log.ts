import { fstatSync, openSync, closeSync, readSync } from 'node:fs';

export const taskPageBytes = 50 * 1024;

function incompleteSuffix(bytes: Buffer, start: number, end: number) {
  let index = end - 1;
  while (index >= start && end - index <= 3 && (bytes[index]! & 0xc0) === 0x80) index--;
  if (index < start) return 0;
  const lead = bytes[index]!;
  const width =
    lead >= 0xc2 && lead <= 0xdf
      ? 2
      : lead >= 0xe0 && lead <= 0xef
        ? 3
        : lead >= 0xf0 && lead <= 0xf4
          ? 4
          : 1;
  const count = end - index;
  return width > count ? count : 0;
}

export function readLog(
  log: string,
  offset: number | undefined,
  limit = taskPageBytes,
  growing = false,
) {
  const fd = openSync(log, 'r');
  try {
    const size = fstatSync(fd).size;
    const requested = Math.min(Math.max(0, offset ?? Math.max(0, size - limit)), size);
    const buffer = Buffer.alloc(Math.min(size - requested, limit + 4));
    const length = readSync(fd, buffer, 0, buffer.length, requested);
    const continuation = (index: number) => (buffer[index]! & 0xc0) === 0x80;
    let start = 0;
    while (requested > 0 && start < length && start < 3 && continuation(start)) start++;
    if (start < length && continuation(start)) start = 0;
    const boundary = Math.min(length, start + limit);
    let end = boundary;
    if (end < length) {
      while (boundary - end < 3 && continuation(end)) end--;
      if (continuation(end)) end = boundary;
    }
    if (growing && end === length) end -= incompleteSuffix(buffer, start, end);
    return {
      text: buffer.toString('utf8', start, end),
      start: requested + start,
      end: requested + end,
      size,
    };
  } finally {
    closeSync(fd);
  }
}

export function replyPage(reply: string, offset = 0, limit = taskPageBytes) {
  const bytes = Buffer.from(reply);
  let start = Math.min(offset, bytes.length);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  let end = Math.min(start + limit, bytes.length);
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: bytes.toString('utf8', start, end), start, end, size: bytes.length };
}

const previewBytes = 12 * 1024;

export function replyPreview(taskId: string, reply: string) {
  if (Buffer.byteLength(reply) <= previewBytes) return reply;
  const head = replyPage(reply, 0, (previewBytes * 2) / 3);
  const tail = replyPage(reply, head.size - previewBytes / 3, previewBytes / 3);
  return [
    head.text,
    `[Report shortened. Read all ${head.size} bytes with task_output using taskId ${taskId}, offset 0, then each nextOffset.]`,
    tail.text,
  ].join('\n\n');
}
