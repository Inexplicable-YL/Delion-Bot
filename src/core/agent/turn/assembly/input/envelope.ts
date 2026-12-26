import { channel } from 'node:diagnostics_channel';
import type { InputAttachment } from './sections';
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
  attachments?: InputAttachment[];
};
interface Decoded {
  meta: UserMessageMeta;
  text: string;
  rest?: string;
  scheduledInput?: boolean;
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
        if (
          item.frame !== undefined &&
          (!record(item.frame) ||
            typeof item.frame.start !== 'number' ||
            !Number.isSafeInteger(item.frame.start) ||
            item.frame.start < 0 ||
            typeof item.frame.length !== 'number' ||
            !Number.isSafeInteger(item.frame.length) ||
            item.frame.length <= 0)
        )
          delete item.frame;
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
            !Number.isSafeInteger(item.file.endLine) ||
            Number(item.file.startLine) < 1 ||
            Number(item.file.endLine) < Number(item.file.startLine)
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
  const allowed = [
    'body',
    'bodyOffset',
    'turnId',
    'inputId',
    'inputIds',
    'tokens',
    'images',
    'sources',
    'sessions',
    'comments',
    'attachments',
    'scheduled',
  ];
  if (
    value.scheduled !== undefined &&
    (!record(value.scheduled) ||
      typeof value.scheduled.manual !== 'boolean' ||
      typeof value.scheduled.title !== 'string' ||
      value.scheduled.title.length > 200)
  ) {
    delete value.scheduled;
    issue('shape', length);
  } else if (record(value.scheduled)) {
    value.scheduled = { title: value.scheduled.title, manual: value.scheduled.manual };
  }
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => allowed.includes(key)),
  ) as UserMessageMeta;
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
  const legacySchedule =
    record(raw.scheduled) && Object.keys(raw.scheduled).length === 1 && identity(raw.scheduled.id);
  if (legacySchedule) delete raw.scheduled;
  const meta = sanitize(raw, end);
  return {
    meta,
    text: meta.body ?? '',
    rest,
    ...(legacySchedule || meta.scheduled ? { scheduledInput: true } : {}),
  };
}
export function encodeEnvelope(meta: UserMessageMeta & { turnId: string }) {
  return prefix + JSON.stringify(meta) + suffix;
}
