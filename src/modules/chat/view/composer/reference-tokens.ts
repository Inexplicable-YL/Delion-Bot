import type { ChatSessionSummary } from '../../../../core/protocol/agent';
import type { WorkspaceEntry } from '../../../workspace/contract';
import type { ChatReference } from './drafts';

export interface ReferenceToken {
  start: number;
  end: number;
  ref: ChatReference;
}

const TRAILING_PUNCT = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  ')',
  ']',
  '}',
  '"',
  "'",
  '`',
  '、',
  '，',
  '。',
  '；',
  '：',
  '！',
  '？',
  '）',
  '】',
  '》',
  '」',
  '’',
  '”',
]);

function knownTitle(value: string, titles: Map<string, ChatReference>): string {
  let end = value.length;
  while (end > 0 && !titles.has(value.slice(0, end)) && TRAILING_PUNCT.has(value[end - 1]!))
    end -= 1;
  return value.slice(0, end);
}

export function matchReferenceTokens(text: string, options: ChatReference[]): ReferenceToken[] {
  const byTitle = new Map<string, ChatReference>();
  let maxLength = 0;
  for (const ref of options) {
    if (!byTitle.has(ref.title)) byTitle.set(ref.title, ref);
    maxLength = Math.max(maxLength, ref.title.length);
  }
  if (!byTitle.size) return [];
  const tokens: ReferenceToken[] = [];
  const word = /\S*/y;
  for (const match of text.matchAll(/(?:^|\s)@(\S+)/g)) {
    const at = (match.index ?? 0) + match[0].length - match[1]!.length - 1;
    if (at < (tokens.at(-1)?.end ?? 0)) continue;
    let segEnd = at + 1 + match[1]!.length;
    let token: ReferenceToken | undefined;
    for (;;) {
      const candidate = knownTitle(text.slice(at + 1, segEnd), byTitle);
      const ref = byTitle.get(candidate);
      if (ref) token = { start: at, end: at + 1 + candidate.length, ref };
      if (segEnd - at - 1 >= maxLength || text[segEnd] !== ' ') break;
      word.lastIndex = segEnd + 1;
      word.exec(text);
      segEnd = word.lastIndex;
    }
    if (token) tokens.push(token);
  }
  return tokens;
}

export function referenceContext(text: string, options: ChatReference[]): ChatReference[] {
  const seen = new Set<string>();
  const refs: ChatReference[] = [];
  for (const token of matchReferenceTokens(text, options)) {
    if (seen.has(token.ref.key)) continue;
    seen.add(token.ref.key);
    refs.push(token.ref);
  }
  return refs;
}

export function sourceReferences(
  sources: { key: string }[],
  sessions: { id: string; title: string }[] = [],
): ChatReference[] {
  return [
    ...sessions.map(({ id, title }) => ({ key: id, title, session: true as const })),
    ...sources.flatMap(({ key }) => {
      if (key.endsWith('/')) return [{ key, title: key }];
      const segments = key.split(/[\\/]/).filter(Boolean);
      return segments.map((_, index) => ({ key, title: segments.slice(index).join('/') }));
    }),
  ];
}

export function fileLinkKey(path: string, cwd: string | null, remoteProjectId: string | null) {
  const absolute =
    !cwd || /^(?:[a-z]:[\\/]|[\\/])/i.test(path)
      ? path
      : `${cwd.replace(/[\\/]+$/, '')}/${path.replace(/^\.[\\/]/, '')}`;
  if (remoteProjectId) return `${remoteProjectId}:${absolute}`;
  return /^[a-z]:[\\/]/i.test(absolute) ? absolute.replaceAll('/', '\\') : absolute;
}

const pad = (value: number) => String(value).padStart(2, '0');

export function sessionReferences(
  sessions: ChatSessionSummary[],
  currentId: string | null,
  files: ChatReference[] = [],
): ChatReference[] {
  const others = sessions
    .filter((session) => session.id !== currentId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const counts = new Map<string, number>();
  for (const { title } of others) counts.set(title, (counts.get(title) ?? 0) + 1);
  const used = new Set(files.map(({ title }) => title));
  return others.map(({ id, title, createdAt }) => {
    const at = new Date(createdAt);
    const suffix = ` · ${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
    const label = counts.get(title)! > 1 || used.has(title) ? `${title}${suffix}` : title;
    let unique = label;
    for (let number = 2; used.has(unique); number += 1) unique = `${label} (${number})`;
    used.add(unique);
    return { key: id, title: unique, session: true };
  });
}

function relativeTo(path: string, base: string): string | null {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(base);
  const target = windows ? path.replaceAll('\\', '/') : path;
  const root = (windows ? base.replaceAll('\\', '/') : base).replace(/\/+$/, '') + '/';
  const matches = windows
    ? target.toLowerCase().startsWith(root.toLowerCase())
    : target.startsWith(root);
  return matches && target.length > root.length ? target.slice(root.length) : null;
}

export function referenceCandidates(
  entries: WorkspaceEntry[],
  cwd: string | null,
  projectId: string | null,
): ChatReference[] {
  if (!cwd) return [];
  const foreign =
    projectId === null
      ? entries
          .filter((entry) => entry.kind === 'project' && entry.path)
          .map((entry) => entry.path!)
      : [];
  const seen = new Set<string>();
  const refs: ChatReference[] = [];
  for (const entry of entries) {
    const path = entry.path;
    if (!path || entry.kind === 'folder' || entry.kind === 'project') continue;
    const title = relativeTo(path, cwd);
    if (title === null || seen.has(title)) continue;
    if (foreign.some((project) => relativeTo(path, project) !== null)) continue;
    seen.add(title);
    refs.push({ key: path, title });
  }
  return refs;
}

export function referenceEntryCandidates(
  entries: WorkspaceEntry[],
  cwd: string | null,
  projectId: string | null,
  remote: string | null | undefined,
  remoteEntries: ChatReference[],
): ChatReference[] {
  if (remote) return remoteEntries;
  return referenceCandidates(entries, cwd, projectId);
}
