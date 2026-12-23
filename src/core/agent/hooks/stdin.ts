import { createHash } from 'node:crypto';
import type { HookTrace } from '../../protocol/hook-audit';
import type { HookFormat } from '../../protocol/hook-preferences';
import type { HookInput } from './events';

export const hookInputLimit = 8_000_000;
const inlineBudget = 2_000_000;
const minimumFieldBytes = 32768;
const reducibleFields = new Set([
  'tool_response',
  'tool_structured_response',
  'error',
  'summary',
  'compact_summary',
  'last_assistant_message',
]);

interface Candidate {
  path: string[];
  bytes: number;
  value: string;
  replace: (text: string) => void;
}

interface Omission {
  field: string;
  original_bytes: number;
  retained_bytes: number;
  sha256: string;
}

function candidates(payload: Record<string, unknown>) {
  const result: Candidate[] = [];
  function visit(parent: Record<string, unknown>, key: string, path: string[]) {
    const value = parent[key];
    if (typeof value === 'string') {
      const bytes = Buffer.byteLength(value);
      if (bytes >= minimumFieldBytes)
        result.push({
          path,
          bytes,
          value,
          replace(text) {
            parent[key] = text;
          },
        });
      return;
    }
    if (!value || typeof value !== 'object' || path.length >= 12) return;
    for (const child of Object.keys(value)) {
      if (child === 'data' || child === 'base64') continue;
      visit(value as Record<string, unknown>, child, [...path, child]);
    }
  }
  for (const name of reducibleFields) visit(payload, name, [name]);
  return result.sort((a, b) => b.bytes - a.bytes);
}

function excerpt(candidate: Candidate, maximum: number): Omission {
  const buffer = Buffer.from(candidate.value);
  let head = Math.floor(maximum / 2);
  let tail = buffer.length - head;
  while ((buffer[head]! & 192) === 128) head--;
  while ((buffer[tail]! & 192) === 128) tail++;
  const removed = tail - head;
  const marker = '\n[' + removed + ' bytes omitted by Nisyro]\n';
  candidate.replace(buffer.toString('utf8', 0, head) + marker + buffer.toString('utf8', tail));
  return {
    field:
      '/' +
      candidate.path.map((part) => part.replaceAll('~', '~0').replaceAll('/', '~1')).join('/'),
    original_bytes: candidate.bytes,
    retained_bytes: candidate.bytes - removed,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

export function commandStdin(
  source: string,
  event: HookInput,
  format: HookFormat,
  trace?: HookTrace,
) {
  const size = Buffer.byteLength(source);
  if (trace) trace.sourceBytes = size;
  if (size <= inlineBudget) return source;
  const name = event.hook_event_name;
  if (
    name === 'PreToolUse' ||
    name === 'PermissionRequest' ||
    name === 'UserPromptSubmit' ||
    name === 'SubagentStart'
  ) {
    if (size > hookInputLimit) throw new Error('HOOK_INPUT_LIMIT');
    return source;
  }
  const payload = JSON.parse(source) as Record<string, unknown>;
  const fields = candidates(payload);
  const omissions: Omission[] = [];
  let remaining = size - inlineBudget;
  for (const field of fields) {
    if (remaining <= 0 || omissions.length >= 128) break;
    const keep = Math.max(8192, field.bytes - remaining - 512);
    const omission = excerpt(field, keep);
    remaining -= omission.original_bytes - omission.retained_bytes - 512;
    omissions.push(omission);
  }
  if (!omissions.length) {
    if (size > hookInputLimit) throw new Error('HOOK_INPUT_LIMIT');
    return source;
  }
  if (format === 'native') payload.input_omissions = omissions;
  const result = JSON.stringify(payload);
  if (Buffer.byteLength(result) > hookInputLimit) throw new Error('HOOK_INPUT_LIMIT');
  if (trace) {
    trace.omittedBytes = omissions.reduce(
      (sum, item) => sum + item.original_bytes - item.retained_bytes,
      0,
    );
    trace.truncated = true;
  }
  return result;
}
