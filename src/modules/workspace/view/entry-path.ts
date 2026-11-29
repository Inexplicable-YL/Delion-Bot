import type { WorkspaceEntry } from '../contract';

export function storageJoin(directory: string, ...parts: string[]): string {
  const separator = directory.includes('\\') ? '\\' : '/';
  return [directory.replace(/[\\/]+$/, ''), ...parts].join(separator);
}

export function workspaceEntryPath(entries: WorkspaceEntry[], id: string): string[] {
  const entry = entries.find((item) => item.id === id);
  if (!entry) return [];
  return entry.parentId
    ? [...workspaceEntryPath(entries, entry.parentId), entry.name]
    : [entry.name];
}

export function chatStorageSessionId(directory: string, path: string): string | null {
  const comparable = (value: string) => {
    const normalized = value.replaceAll('\\', '/');
    return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const root = comparable(directory).replace(/\/+$/, '');
  const target = comparable(path);
  for (const folder of ['chat-sessions', 'chat-share']) {
    const prefix = `${root}/${folder}/`;
    if (target.startsWith(prefix)) return target.slice(prefix.length).split('/')[0] || null;
  }
  return null;
}

export function isChatStoragePath(directory: string, path: string): boolean {
  return chatStorageSessionId(directory, path) !== null;
}
