import { useSessions } from '../../../modules/chat/view';
import { useWorkbenchLayout } from '../workbench/layout-store';
import { useNavigationStore } from './view';

export const sessionDragType = 'application/x-delion-session';
export const archivedSessionDragType = 'application/x-delion-archived-session';

export function acceptsSessionDrop(types: readonly string[]): boolean {
  return types.includes(sessionDragType) && useWorkbenchLayout.getState().owner?.kind === 'project';
}

export function openDroppedSession(dataTransfer: DataTransfer, groupId: string, index?: number) {
  const sessionId = dataTransfer.getData(sessionDragType);
  const { owner } = useWorkbenchLayout.getState();
  if (!sessionId || owner?.kind !== 'project') return;
  const open = () => {
    if (useSessions.getState().lists[owner.id]?.some((session) => session.id === sessionId))
      useWorkbenchLayout.getState().openTab(`chat:${sessionId}`, groupId, { index });
  };
  if (dataTransfer.types.includes(archivedSessionDragType))
    useNavigationStore
      .getState()
      .requestChatRestore(sessionId, owner.id, dataTransfer.getData(archivedSessionDragType), open);
  else open();
}
