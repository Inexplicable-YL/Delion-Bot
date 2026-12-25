import { channel } from 'node:diagnostics_channel';
import { readTokens } from './native-tokens';
import type { WorkspaceChat } from '../../../../protocol/agent';
const events = channel('nisyro.agent.turn.input_envelope');
const prefix = '<nisyro-meta>';
const suffix = '</nisyro-meta>\n';
export type UserMessageMeta = Omit<Partial<WorkspaceChat['messages'][number]>, 'attachments'> & {
  body?: string;
  bodyOffset?: number;
  inputId?: string;
  inputIds?: string[];
  attachments?: { id?: string; name: string; path?: string }[];
};
interface Decoded {
  meta: UserMessageMeta;
  text: string;
  rest?: string;
}
type Issue =
  | 'unterminated'
  | 'oversize'
  | 'json'
  | 'shape'
  | 'identity'
  | 'body'
  | 'offset'
  | 'token'
  | 'collection';
function issue(reason: Issue, length: number) {
  if (events.hasSubscribers) events.publish({ reason, length });
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identity(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 2048 && !/\p{Cc}/u.test(id);
}
function optionalText(value: unknown, max = 32768) {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}
function validCollection(name: string, value: unknown) {
  if (!Array.isArray(value) || value.length > 16384) return false;
  for (const item of value) {
    if (!record(item)) return false;
    switch (name) {
      case 'images':
        if (!identity(item.id) || typeof item.name !== 'string') return false;
        break;
      case 'attachments':
        if (typeof item.name !== 'string' || !optionalText(item.path) || !optionalText(item.id))
          return false;
        break;
      case 'sessions':
        if (!identity(item.id) || typeof item.title !== 'string') return false;
        break;
      case 'sources':
        if (typeof item.key !== 'string' || typeof item.title !== 'string') return false;
        break;
      case 'comments':
        if (typeof item.quote !== 'string' || typeof item.comment !== 'string') return false;
        if (item.file !== undefined) {
          if (
            !record(item.file) ||
            typeof item.file.path !== 'string' ||
            !Number.isSafeInteger(item.file.startLine) ||
            !Number.isSafeInteger(item.file.endLine)
          )
            return false;
        }
        break;
    }
  }
  return true;
}
function sanitize(value: Record<string, unknown>, length: number) {
  const body = typeof value.body === 'string' ? value.body : '';
  if (value.inputId !== undefined && !identity(value.inputId)) {
    issue('identity', length);
    delete value.inputId;
  }
  if (value.inputIds !== undefined) {
    if (
      !Array.isArray(value.inputIds) ||
      value.inputIds.length > 4096 ||
      !value.inputIds.every(identity)
    ) {
      delete value.inputIds;
      issue('identity', length);
    } else value.inputIds = Array.from(new Set(value.inputIds));
  }
  if (value.tokens !== undefined) {
    const tokens = readTokens(value.tokens, body);
    if (!tokens) {
      delete value.tokens;
      issue('token', length);
    } else value.tokens = tokens;
  }
  if (
    value.bodyOffset !== undefined &&
    (!Number.isSafeInteger(value.bodyOffset) ||
      typeof value.bodyOffset !== 'number' ||
      value.bodyOffset < 0)
  ) {
    delete value.tokens;
    delete value.bodyOffset;
    issue('offset', length);
  }
  for (const name of ['sources', 'sessions', 'images', 'attachments', 'comments'] as const) {
    if (value[name] !== undefined && !validCollection(name, value[name])) {
      delete value[name];
      issue('collection', length);
    }
  }
  return value as UserMessageMeta;
}
export function decodeEnvelope(text: string): Decoded {
  if (!text.startsWith(prefix)) return { meta: {}, text };
  const end = text.indexOf(suffix, prefix.length);
  if (end < 0) {
    issue('unterminated', text.length);
    return { meta: {}, text };
  }
  const rest = text.slice(end + suffix.length);
  const fallback = (kind: Issue) => {
    issue(kind, end);
    return { meta: {}, text: rest, rest };
  };
  if (end > 16 * 1024 * 1024) return fallback('oversize');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(prefix.length, end));
  } catch {
    return fallback('json');
  }
  if (!record(raw)) return fallback('shape');
  if (raw.turnId !== undefined && !identity(raw.turnId)) return fallback('identity');
  if (raw.body !== undefined && typeof raw.body !== 'string') return fallback('body');
  const meta = sanitize(raw, end);
  return { meta, text: meta.body ?? '', rest };
}
export function encodeEnvelope(meta: UserMessageMeta & { turnId: string }) {
  return prefix + JSON.stringify(meta) + suffix;
}
