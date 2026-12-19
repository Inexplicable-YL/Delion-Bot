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

type PageBudget = { bytes: number; json: boolean };

function outputPage(
  bytes: Buffer,
  start: number,
  end: number,
  size: number,
  base: number,
  budget?: PageBudget,
) {
  let text = bytes.toString('utf8', start, end);
  if (budget) {
    const cost = (value: string) =>
      budget.json ? Buffer.byteLength(JSON.stringify(value)) - 2 : Buffer.byteLength(value);
    if (cost(text) > budget.bytes) {
      let low = start;
      let high = end;
      while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (cost(bytes.toString('utf8', start, middle)) <= budget.bytes) low = middle;
        else high = middle;
      }
      end = low - incompleteSuffix(bytes, start, low);
      text = bytes.toString('utf8', start, end);
    }
  }
  return { text, start: base + start, end: base + end, size };
}

export function readLog(
  log: string,
  offset: number | undefined,
  limit = taskPageBytes,
  growing = false,
  budget?: PageBudget,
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
    return outputPage(buffer, start, end, size, requested, budget);
  } finally {
    closeSync(fd);
  }
}

export function replyPage(reply: string, offset = 0, limit = taskPageBytes, budget?: PageBudget) {
  const bytes = Buffer.from(reply);
  let start = Math.min(offset, bytes.length);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  let end = Math.min(start + limit, bytes.length);
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return outputPage(bytes, start, end, bytes.length, 0, budget);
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
