import type { WorkspaceEntry } from '../../../../modules/workspace/contract';
import { useWorkspaceStore } from '../../../../modules/workspace/view';
import { purgeRemovedEntries } from '../../workbench/removed-cleanup';

const none: readonly WorkspaceEntry[] = [];

export function projectsOfConnection(
  entries: readonly WorkspaceEntry[],
  connectionId: string | undefined,
): readonly WorkspaceEntry[] {
  return connectionId
    ? entries.filter((entry) => entry.kind === 'project' && entry.remoteId === connectionId)
    : none;
}

export function useRemoteProjects(connectionId: string | undefined): readonly WorkspaceEntry[] {
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  return projectsOfConnection(entries, connectionId);
}

export async function forgetRemoteProjects(): Promise<void> {
  await useWorkspaceStore.getState().refresh();
  purgeRemovedEntries(
    new Set(useWorkspaceStore.getState().workspace.entries.map((entry) => entry.id)),
  );
}
