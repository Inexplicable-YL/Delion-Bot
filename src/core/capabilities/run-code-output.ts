import { shortenPtcReturnValue } from '../agent/turn/execution/structured-return';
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
  if (!/^\s*[[{]/.test(text) || budget < 128 * 2) return headTail(text, budget);
  const { text: preview, report } = shortenPtcReturnValue(text, budget - 128);
  if (report.mode === 'head') return headTail(text, budget);
  if (report.mode === 'none') return preview;
  const notice =
    '[Structured preview of ' +
    Buffer.byteLength(text) +
    ' bytes. Some fields or values were shortened.]';
  const result = preview + '\n' + notice;
  return Buffer.byteLength(result) <= budget ? result : preview;
}
export interface SavedProgramOutput {
  path: string;
  bytes: number;
  kind: 'return' | 'display' | 'envelope';
  tool?: string;
  callId?: string;
}

export function createProgramOutput(
  session: string,
  signal: AbortSignal,
  record?: (output: SavedProgramOutput) => void,
  window = Infinity,
) {
  const saved = new Map<string, Promise<string>>();
  return async (text: string, child?: string, callId?: string) => {
    const budget = child
      ? displayBytes
      : Math.min(returnBytes, Math.max(2048, Math.floor(window / 2)));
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
        record?.({
          path,
          bytes: Buffer.byteLength(text),
          kind: child ? 'display' : 'return',
          ...(child && { tool: child, callId }),
        });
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

export function programTruncation(name: string, data: unknown, details: object, args?: object) {
  const shortened = 'truncated' in details && details.truncated === true;
  if (!data || typeof data !== 'object') return { truncated: shortened };
  const truncated =
    shortened ||
    ('truncated' in data && data.truncated === true) ||
    ('output_truncated' in data && data.output_truncated === true) ||
    ('limited' in data && data.limited === true);
  const saved =
    (name === 'command' || name === 'task_output') &&
    'full_output_path' in data &&
    typeof data.full_output_path === 'string'
      ? { full_output_path: data.full_output_path }
      : {};
  if (name === 'session_search' && 'next' in data && data.next && typeof data.next === 'object')
    return { truncated: true, hasMore: true, next: { cursor: data.next } };
  if (
    (name === 'session_read' || name === 'recall_output') &&
    'before' in data &&
    typeof data.before === 'string'
  )
    return { truncated: true, hasMore: true, next: { before: data.before } };
  if (
    name === 'task_list' &&
    'nextCursor' in data &&
    data.nextCursor &&
    typeof data.nextCursor === 'object'
  )
    return { truncated: true, hasMore: true, next: { cursor: data.nextCursor } };
  if (
    (name === 'recall_output' || name === 'session_read') &&
    'nextMatchOffset' in data &&
    typeof data.nextMatchOffset === 'number'
  )
    return {
      truncated: true,
      hasMore: true,
      next: { offset: data.nextMatchOffset },
      ...('nextOffset' in data &&
        typeof data.nextOffset === 'number' && { nextPage: { offset: data.nextOffset } }),
    };
  if (
    name === 'recall_output' &&
    'matched' in data &&
    typeof data.matched === 'boolean' &&
    !('nextMatchOffset' in data)
  ) {
    const moreText = 'nextOffset' in data && typeof data.nextOffset === 'number';
    return {
      truncated: truncated || moreText,
      hasMore: false,
      ...(moreText && { nextPage: { offset: data.nextOffset } }),
    };
  }
  if (
    name === 'recall_output' &&
    'nextCallOffset' in data &&
    typeof data.nextCallOffset === 'number'
  )
    return { truncated: true, hasMore: true, next: { callOffset: data.nextCallOffset } };
  if (
    name === 'recall_output' &&
    'nextArtifactOffset' in data &&
    typeof data.nextArtifactOffset === 'number'
  )
    return { truncated: true, hasMore: true, next: { artifactOffset: data.nextArtifactOffset } };
  if (name === 'task_output' && 'hasMore' in data && typeof data.hasMore === 'boolean') {
    if ('matched' in data || 'tail' in data) {
      const offset =
        'nextMatchOffset' in data
          ? data.nextMatchOffset
          : 'previousOffset' in data
            ? data.previousOffset
            : undefined;
      return {
        truncated: truncated || data.hasMore || typeof offset === 'number',
        hasMore: typeof offset === 'number',
        ...(typeof offset === 'number' && { next: { offset } }),
        ...saved,
      };
    }
    const hasMore = data.hasMore && 'nextOffset' in data && typeof data.nextOffset === 'number';
    return {
      truncated: truncated || data.hasMore,
      hasMore,
      ...(hasMore && { next: { offset: data.nextOffset } }),
      ...saved,
    };
  }
  if (
    ['read', 'grep', 'ls', 'find'].includes(name) &&
    'next' in data &&
    data.next &&
    typeof data.next === 'object'
  ) {
    return { truncated: true, hasMore: true, next: data.next };
  }
  if (
    name === 'nisyro' &&
    args &&
    'command' in args &&
    args.command === 'help' &&
    'input' in args &&
    args.input &&
    typeof args.input === 'object' &&
    'view' in data &&
    'nextOffset' in data &&
    typeof data.nextOffset === 'number'
  ) {
    return {
      truncated: true,
      hasMore: true,
      next: {
        input: {
          ...args.input,
          offset: data.nextOffset,
          ...('revision' in data && { revision: data.revision }),
        },
      },
    };
  }
  if (name === 'tool_search') {
    if ('nextSchemaOffset' in data && typeof data.nextSchemaOffset === 'number')
      return { truncated: true, hasMore: true, next: { schemaOffset: data.nextSchemaOffset } };
    if ('nextOffset' in data && typeof data.nextOffset === 'number')
      return { truncated: true, hasMore: true, next: { offset: data.nextOffset, schemaOffset: 0 } };
  }
  if (
    (name === 'web_fetch' ||
      name === 'session_read' ||
      name === 'recall_output' ||
      name === 'task_list') &&
    'nextOffset' in data &&
    typeof data.nextOffset === 'number'
  )
    return { truncated: true, hasMore: true, next: { offset: data.nextOffset } };
  return { truncated, ...saved };
}

const maxChildResultBytes = 2 * 1024 * 1024;

export async function deliverProgramResult(
  session: string,
  signal: AbortSignal,
  text: string,
  call: { name: string; id: string; isError: boolean; code: unknown },
): Promise<{ text: string; preview?: string; saved?: SavedProgramOutput }> {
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
  const preview = returnPreview(text, displayBytes - Buffer.byteLength(note) - 2) + '\n\n' + note;
  return {
    preview,
    ...(path && {
      saved: { path, bytes, kind: 'envelope', tool: call.name, callId: call.id },
    }),
    text: JSON.stringify({
      status: 'failed',
      isError: true,
      data: null,
      truncation: { truncated: true, bytes, full_output_path: path },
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
