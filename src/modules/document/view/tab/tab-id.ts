import type { TabId } from '../../../../core/protocol/workbench';

export type DocumentTabTarget = { entryId: string };

export function documentTabId(key: string): TabId {
  return `document:${key}`;
}

export function parseDocumentTabId(tabId: string): DocumentTabTarget | null {
  if (!tabId.startsWith('document:')) return null;
  const payload = tabId.slice('document:'.length);
  return payload ? { entryId: payload } : null;
}
