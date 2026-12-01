import type { TabId } from '../../../workspace/contract';
import { useWorkspaceStore } from '../../../workspace/view';
import { NoteTab } from './NoteTab';
import { PreviewTab } from './PreviewTab';
import { documentSurfaceOf, parseDocumentTabId } from './tab-id';

export function DocumentTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const target = parseDocumentTabId(tabId);
  const key = target && 'entryId' in target ? target.entryId : null;
  if (key === null) return <PreviewTab tabId={tabId} groupId={groupId} />;
  return documentSurfaceOf(key, entries) === 'editor' ? (
    <NoteTab tabId={tabId} groupId={groupId} />
  ) : (
    <PreviewTab tabId={tabId} groupId={groupId} />
  );
}
