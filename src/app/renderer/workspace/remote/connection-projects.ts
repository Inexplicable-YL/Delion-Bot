import { useWorkspaceStore } from '../../../../modules/workspace/view';
import { purgeRemovedEntries } from '../../workbench/removed-cleanup';

export function remoteProjectsOf(connectionId: string) {
  return useWorkspaceStore
    .getState()
    .workspace.entries.filter(
      (entry) => entry.kind === 'project' && entry.remoteId === connectionId,
    );
}

export async function forgetRemoteProjects(): Promise<void> {
  await useWorkspaceStore.getState().refresh();
  purgeRemovedEntries(
    new Set(useWorkspaceStore.getState().workspace.entries.map((entry) => entry.id)),
  );
}
