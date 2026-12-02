import type { TabId } from '../../../../core/protocol/workbench';
import { useWorkspaceStore } from '../../../workspace/view';
import { EditorSurface } from './EditorSurface';
import { ViewerSurface } from './ViewerSurface';
import { documentSurfaceOf, parseDocumentTabId } from './tab-id';

export function DocumentTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const target = parseDocumentTabId(tabId);
  const key = target && 'entryId' in target ? target.entryId : null;
  if (key === null) return <ViewerSurface tabId={tabId} groupId={groupId} />;
  return documentSurfaceOf(key, entries) === 'editor' ? (
    <EditorSurface tabId={tabId} groupId={groupId} />
  ) : (
    <ViewerSurface tabId={tabId} groupId={groupId} />
  );
}
