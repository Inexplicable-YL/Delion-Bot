import { isTimelineReview, parseReviewTabId } from '../../../modules/review/view/tab/tab-id';
import { parseDocumentTabId } from '../../../modules/document/view/tab/tab-id';
import type { WorkspaceEntry } from '../../../modules/workspace/contract';
import { storageJoin } from '../../../modules/workspace/view';
import { t } from '../../../core/protocol/i18n';

export function chatSharePath(directory: string, sessionId: string): string {
  return storageJoin(directory, 'chat-share', sessionId);
}

export function chatUploadsPath(directory: string, sessionId: string): string {
  return storageJoin(directory, 'chat-sessions', sessionId, 'uploads');
}

export function shareTarget(
  directory: string,
  tab: string | null,
): { sessionId: string; file: string | null } | null {
  if (!tab) return null;
  if (tab.startsWith('chat:')) {
    const sessionId = tab.slice('chat:'.length);
    return sessionId ? { sessionId, file: null } : null;
  }
  if (tab.startsWith('review:')) {
    const target = parseReviewTabId(tab);
    if (isTimelineReview(target) && target.path.startsWith('share/')) {
      return {
        sessionId: target.sessionId,
        file: storageJoin(
          chatSharePath(directory, target.sessionId),
          ...target.path.slice(6).split('/'),
        ),
      };
    }
  }
  const document = parseDocumentTabId(tab);
  const payload = document && 'entryId' in document ? document.entryId : tab;
  if (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(payload)) return null;
  const root = storageJoin(directory, 'chat-share').replaceAll('\\', '/').replace(/\/$/, '');
  const path = payload.replaceAll('\\', '/');
  const comparable = (value: string) => (/^[a-z]:/i.test(value) ? value.toLowerCase() : value);
  const base = comparable(root);
  const current = comparable(path);
  if (current !== base && !current.startsWith(`${base}/`)) return null;
  const rest = path.slice(root.length).replace(/^\//, '');
  const cut = rest.indexOf('/');
  const sessionId = cut === -1 ? rest : rest.slice(0, cut);
  if (!sessionId || sessionId === '.' || sessionId === '..') return null;
  return { sessionId, file: cut === -1 ? null : payload };
}

function expandedShareIds(directory: string, sessionId: string, file: string | null): string[] {
  const root = chatSharePath(directory, sessionId);
  const ids = [root];
  if (!file) return ids;
  const normalizedRoot = root.replaceAll('\\', '/');
  const normalizedFile = file.replaceAll('\\', '/');
  if (!normalizedFile.startsWith(`${normalizedRoot}/`)) return ids;
  let current = root;
  for (const part of normalizedFile
    .slice(normalizedRoot.length + 1)
    .split('/')
    .slice(0, -1)) {
    current = storageJoin(current, part);
    ids.push(current);
  }
  return ids;
}

function folder(directory: string, session: { id: string; title: string }): WorkspaceEntry {
  const path = chatSharePath(directory, session.id);
  return {
    id: path,
    parentId: null,
    name: session.title || t('shell.new_chat'),
    kind: 'folder',
    path,
    updatedAt: '',
  };
}

export function shareEntriesWithChildren(
  roots: readonly WorkspaceEntry[],
  loaded: readonly WorkspaceEntry[],
): WorkspaceEntry[] {
  const kept = new Map(roots.map((entry) => [entry.id, entry]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of loaded) {
      if (kept.has(entry.id) || !entry.parentId || !kept.has(entry.parentId)) continue;
      kept.set(entry.id, entry);
      changed = true;
    }
  }
  return [...kept.values()];
}

export interface SessionShare {
  rootId: string;
  selectedId: string | null;
  expandedIds: string[];
  entries: WorkspaceEntry[];
  title: string;
}

export function sessionShare(input: {
  directory: string;
  sessionId: string;
  title: string;
  focusedTab: string | null;
  loaded: readonly WorkspaceEntry[];
}): SessionShare {
  const root = folder(input.directory, { id: input.sessionId, title: input.title });
  const focused = shareTarget(input.directory, input.focusedTab);
  const file = focused?.sessionId === input.sessionId ? focused.file : null;
  return {
    rootId: root.id,
    selectedId: file,
    expandedIds: expandedShareIds(input.directory, input.sessionId, file),
    entries: shareEntriesWithChildren([root], input.loaded),
    title: root.name,
  };
}
