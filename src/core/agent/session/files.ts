import { t as i18nT } from '../../protocol/i18n';
import { hostPorts } from '../../ports';
import * as changes from '../files/changes';
import {
  chatFileHistory,
  chatFileKey,
  readChatFileVersion,
  type ChangeSource,
} from '../files/chat-files';
import { projectTimeline } from '../files/project-history';
import { fullAccess } from '../sandbox/mode';
import { scopedReferencePath } from '../sandbox/scoped-files';
import { resolveSessionFile } from '../files/session-path';
import { isRemoteSession, row, sessionCwd, type SessionRow } from './store';

export function chatReferencePath(meta: SessionRow, rawPath: string): string | null {
  if (meta.project_id !== null) return null;
  const key = chatFileKey(rawPath);
  return key?.sessionId === meta.id ? scopedReferencePath(meta, rawPath) : null;
}

function sessionFilePath(sessionId: string, rawPath: string): string {
  const meta = row(sessionId);
  if (isRemoteSession(meta)) throw new Error(i18nT('core.the_file_of_the'));
  const chatPath = chatReferencePath(meta, rawPath);
  if (chatPath) return chatPath;
  if (!fullAccess(meta)) return scopedReferencePath(meta, rawPath);
  return resolveSessionFile(sessionCwd(meta.project_id, meta.cwd), rawPath);
}

export function revealSessionFile(sessionId: string, path: string): void {
  hostPorts().desktop.reveal(sessionFilePath(sessionId, path));
}

export async function openSessionFile(sessionId: string, path: string): Promise<void> {
  await hostPorts().desktop.open(sessionFilePath(sessionId, path));
}

export function locateSessionFile(sessionId: string, path: string): string {
  return sessionFilePath(sessionId, path);
}

export function listSessionTurnChanges(id: string) {
  row(id);
  return changes.listTurnChanges(id);
}

export function readSessionTurnChanges(id: string, turnId: string, includeStats = false) {
  row(id);
  return changes.readTurnChanges(id, turnId, includeStats);
}

export function readSessionTurnFileChange(id: string, turnId: string, path: string) {
  row(id);
  return changes.readTurnFileChange(id, turnId, path);
}

const sessionTitle = (id: string) => {
  try {
    return row(id).title;
  } catch {
    return null;
  }
};

function timelineSource(source: ChangeSource) {
  switch (source.kind) {
    case 'user':
      return source;
    case 'agent':
    case 'branch':
      return {
        kind: source.kind,
        sessionId: source.sessionId,
        title: sessionTitle(source.sessionId),
      };
    case 'restore':
      return source;
    case 'revert':
      return { kind: source.turnIds.length === 0 ? ('restore' as const) : ('revert' as const) };
  }
}

export async function chatFileTimeline(file: string) {
  const key = chatFileKey(file);
  if (!key || sessionTitle(key.sessionId) === null) return null;
  const history = await chatFileHistory(key.sessionId, key.path);
  return {
    sessionId: key.sessionId,
    path: key.path,
    entries: history.toReversed().map(({ event, toEventId, change, name }) => ({
      fromEventId: event.id,
      toEventId,
      at: event.at,
      name,
      exists: change.after !== null,
      restorable: change.after?.stored ?? true,
      status: !change.before
        ? ('added' as const)
        : !change.after
          ? ('deleted' as const)
          : ('modified' as const),
      source: timelineSource(event.source),
    })),
  };
}

export async function projectFileTimeline(projectId: string, path: string | null, limit: number) {
  const timeline = await projectTimeline(projectId, path, limit);
  return {
    ...timeline,
    local: timeline.local.map((entry) => ({ ...entry, source: timelineSource(entry.source) })),
  };
}

export function readChatFileVersionChange(
  sessionId: string,
  fromEventId: string,
  toEventId: string,
  path: string,
) {
  row(sessionId);
  return readChatFileVersion(sessionId, fromEventId, toEventId, path);
}
