import { formatByName, opensInEditor } from '../../../../core/protocol/files';
import type { WorkspaceEntry } from '../../../workspace/contract';
import type { TabId } from '../../../../core/protocol/workbench';
import { parseRemoteNodeId } from '../../../workspace/contract';

export type DocumentTabTarget = { entryId: string };

export type DocumentSurface = 'editor' | 'viewer';

const absolutePath = /^(?:[a-z]:[\\/]|\/)/i;

export function documentTabId(key: string): TabId {
  return `document:${key}`;
}

export function parseDocumentTabId(tabId: string): DocumentTabTarget | null {
  if (!tabId.startsWith('document:')) return null;
  const payload = tabId.slice('document:'.length);
  return payload ? { entryId: payload } : null;
}

export function documentSurfaceOf(key: string, entries: WorkspaceEntry[]): DocumentSurface {
  const remote = parseRemoteNodeId(key);
  if (remote) return formatByName(remote.path) === 'markdown' ? 'editor' : 'viewer';
  const entry = entries.find((item) => item.id === key);
  const file = entry?.kind === 'file' || (!entry && absolutePath.test(key));
  return file && opensInEditor(entry?.name ?? key) ? 'editor' : 'viewer';
}
