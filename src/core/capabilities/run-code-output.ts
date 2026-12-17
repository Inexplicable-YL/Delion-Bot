import { hash } from 'node:crypto';
import { saveToolOutput } from '../agent/sandbox/command-output';

const displayBytes = 32 * 1024;
const returnBytes = 64 * 1024;

function headTail(text: string, budget: number) {
  const bytes = Buffer.from(text);
  if (bytes.length <= budget) return text;
  const marker = '\n… [omitted] …\n';
  const keep = budget - Buffer.byteLength(marker);
  let start = Math.floor(keep * 0.75);
  let end = bytes.length - (keep - start);
  while ((bytes[start]! & 0xc0) === 0x80) start--;
  while ((bytes[end]! & 0xc0) === 0x80) end++;
  return bytes.toString('utf8', 0, start) + marker + bytes.toString('utf8', end);
}

function returnPreview(text: string, budget: number) {
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = JSON.parse(text);
      for (const [size, items] of [
        [8192, Infinity],
        [1024, Infinity],
        [128, Infinity],
        [128, 128],
        [64, 16],
      ] as const) {
        const preview = JSON.stringify(data, (_key, value: unknown) => {
          if (typeof value === 'string' && Buffer.byteLength(value) > size)
            return headTail(value, size);
          if (Array.isArray(value) && value.length > items)
            return [
              ...value.slice(0, items / 2),
              `… [${value.length - items} items omitted] …`,
              ...value.slice(-items / 2),
            ];
          return value;
        });
        if (Buffer.byteLength(preview) <= budget) return preview;
      }
    } catch {
      return headTail(text, budget);
    }
  }
  return headTail(text, budget);
}

export function createProgramOutput(session: string, signal: AbortSignal) {
  const saved = new Map<string, Promise<string>>();
  return async (text: string, child?: string) => {
    const budget = child ? displayBytes : returnBytes;
    if (Buffer.byteLength(text) <= budget) return text;
    let note: string;
    if (child === 'read') note = '[Display shortened. Use read on the source for the full page.]';
    else if (child === 'task_output' && text.includes('\nfull_output_path: '))
      note = '[Display shortened. Use the task log above for the full output.]';
    else {
      try {
        const key = hash('sha256', text);
        const writing = saved.get(key) ?? saveToolOutput(session, text, signal);
        saved.set(key, writing);
        const path = await writing;
        note = `[Preview only. Use read or grep with full_output_path: ${path}]`;
      } catch {
        signal.throwIfAborted();
        note = '[Preview only. Could not save the full output.]';
      }
    }
    const remaining = budget - Buffer.byteLength(note) - 2;
    return (child ? headTail(text, remaining) : returnPreview(text, remaining)) + '\n\n' + note;
  };
}

const maxChildResultBytes = 2 * 1024 * 1024;

export async function deliverProgramResult(
  session: string,
  signal: AbortSignal,
  text: string,
  call: { name: string; id: string; isError: boolean; code: unknown },
) {
  const bytes = Buffer.byteLength(text);
  if (bytes <= maxChildResultBytes) return { text };
  let path: string | undefined;
  try {
    path = await saveToolOutput(session, text, signal);
  } catch {
    signal.throwIfAborted();
  }
  const message =
    'Tool ' +
    (call.isError ? 'failed' : 'completed') +
    '. The result exceeds 2 MiB. Check completed effects before retrying.';
  const note = path
    ? '[Use read or grep with full_output_path: ' + path + ']'
    : '[Could not save the full result.]';
  const preview = headTail(text, displayBytes - Buffer.byteLength(note) - 2) + '\n\n' + note;
  return {
    preview,
    text: JSON.stringify({
      status: 'failed',
      isError: true,
      data: null,
      truncation: { truncated: true, bytes },
      error: {
        code: call.isError && typeof call.code === 'string' ? call.code : 'PTC_RESULT_TOO_LARGE',
        message: message + ' ' + note,
        toolName: call.name,
        toolCallId: call.id,
        toolSucceeded: !call.isError,
        full_output_path: path,
      },
    }),
  };
}
