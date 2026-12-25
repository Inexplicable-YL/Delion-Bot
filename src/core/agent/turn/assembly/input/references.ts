import type { ChatAskInput, ChatComment } from '../../../../protocol/agent';
import { t } from '../../../../protocol/i18n';
import { permissionGates } from '../../../permissions/policy';
import type { ExecutionMode } from '../../../sandbox/mode';

export interface ReferenceScope {
  mode: ExecutionMode;
  path: (source: string) => string | null;
  title: (id: string) => string | undefined;
}
export interface ResolvedChange {
  quote: string;
  comment: string;
  path: string;
  lines: string;
}
export type ReferenceInput = Pick<ChatAskInput, 'context' | 'comments' | 'sessions'>;
function tooLarge(): never {
  throw new Error(t('core.the_input_exceeds_the'));
}
function invalid(): never {
  throw new Error(t('core.invalid_file_reference'));
}
function checkPath(path: string) {
  if (!path || path.length > 32767 || path.includes('\u0000')) invalid();
}
export function validateReferences(input: ReferenceInput) {
  if (
    input.context.length > 2048 ||
    (input.sessions?.length ?? 0) > 256 ||
    input.comments.length > 512
  )
    tooLarge();
  let bytes = 0;
  const charge = (value: string) => {
    bytes += Buffer.byteLength(value);
    if (bytes > 2 * 1024 * 1024) tooLarge();
  };
  for (const source of input.context) {
    checkPath(source);
    charge(source);
  }
  for (const ref of input.sessions ?? []) {
    if (!ref.id || ref.id.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(ref.id) || ref.id === 'current')
      invalid();
    if (ref.title.length > 500) tooLarge();
    charge(ref.title);
  }
  for (const { quote, comment, file } of input.comments) {
    if (quote.length > 20000 || comment.length > 20000) tooLarge();
    if (!quote.trim()) invalid();
    charge(quote);
    charge(comment);
    if (!file) continue;
    checkPath(file.path);
    charge(file.path);
    if (
      !Number.isSafeInteger(file.startLine) ||
      !Number.isSafeInteger(file.endLine) ||
      file.startLine < 1 ||
      file.endLine < file.startLine
    )
      invalid();
  }
}
interface Candidate {
  source: string;
  resolved: string | null;
}
function visible(mode: ExecutionMode) {
  return permissionGates.sessionReference[mode] !== 'deny';
}
export function prepareReferences(input: ReferenceInput, initial: ReferenceScope) {
  validateReferences(input);
  const candidates = new Map<string, Candidate>();
  const reserve = (source: string) => {
    if (!candidates.has(source)) candidates.set(source, { source, resolved: initial.path(source) });
  };
  for (const source of input.context) reserve(source);
  for (const { file } of input.comments) if (file) reserve(file.path);
  const ids = new Set(input.sessions?.map(({ id }) => id));
  const admitted = new Set<string>();
  if (visible(initial.mode))
    for (const id of ids) if (initial.title(id) !== undefined) admitted.add(id);
  return (current: ReferenceScope) => {
    const sources: { key: string; title: string }[] = [];
    const found = new Set<string>();
    const paths = new Map<string, string>();
    let revoked = 0;
    let unavailable = 0;
    for (const { source, resolved } of candidates.values()) {
      if (!resolved) {
        unavailable++;
        continue;
      }
      const path = current.path(source);
      if (!path || path !== resolved) {
        revoked++;
        continue;
      }
      paths.set(source, path);
      if (!found.has(path)) {
        found.add(path);
        sources.push({ key: path, title: path });
      }
    }
    const comments: ChatComment[] = [];
    const changes: ResolvedChange[] = [];
    const replies: ChatComment[] = [];
    for (const entry of input.comments) {
      const { file, quote, comment } = entry;
      if (!file) {
        replies.push(entry);
        comments.push(entry);
        continue;
      }
      const path = paths.get(file.path);
      if (!path) continue;
      comments.push(entry);
      changes.push({
        quote,
        comment,
        path,
        lines: String(file.startLine) + '-' + String(file.endLine),
      });
    }
    const sessions: { id: string; title: string }[] = [];
    if (visible(current.mode))
      for (const id of admitted) {
        const title = current.title(id);
        if (title !== undefined) sessions.push({ id, title: title.slice(0, 500) });
      }
    return {
      sources,
      changes,
      replies,
      sessions,
      comments,
      facts: {
        requestedPaths: candidates.size,
        uniquePaths: sources.length,
        unavailable,
        revoked,
        aliases: paths.size - sources.length,
        requestedSessions: ids.size,
        sessions: sessions.length,
        unavailableSessions: ids.size - admitted.size,
        revokedSessions: admitted.size - sessions.length,
        changes: changes.length,
        replies: replies.length,
        omittedComments: input.comments.length - comments.length,
      },
    };
  };
}
export type PublishedReferences = ReturnType<ReturnType<typeof prepareReferences>>;
