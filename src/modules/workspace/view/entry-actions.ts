import { t as i18nT } from '../../../core/protocol/i18n';
import { type WorkspaceEntry } from '../contract';
import { workspaceClient } from './client';
import { useWorkspaceStore } from './store';
import { localPathsOf } from './local-paths';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import type { WorkspaceHost } from './WorkspaceHost';

export async function updateEntry(
  id: string,
  input: { name?: string; parentId?: string | null; kind?: 'folder' | 'project' },
  host: WorkspaceHost,
) {
  const item = useWorkspaceStore.getState().workspace.entries.find((entry) => entry.id === id);
  const from = item?.path ?? id;
  if (!(await host.saveEditedFiles(from))) throw new Error(i18nT('workspace.the_file_has_not'));
  const result = await workspaceClient.update({ id, patch: input });
  if (result?.fromPath && result.toPath) host.relocatePaths(result.fromPath, result.toPath);
  return result;
}

export type EntryAction =
  'folder' | 'project' | 'note' | 'rename' | 'move' | 'remove' | 'promote' | 'import';

export const runEntryWork = async (work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    showToast({
      variant: 'error',
      title: i18nT('workspace.entry_operation_failed'),
      description: errorMessage(error),
    });
  }
};

export function isDescendant(entries: WorkspaceEntry[], id: string, ancestor: string): boolean {
  let parent = entries.find((e) => e.id === id)?.parentId;
  while (parent) {
    if (parent === ancestor) return true;
    parent = entries.find((e) => e.id === parent)?.parentId;
  }
  return false;
}

export function moveEntries(
  ids: string[],
  targetId: string | null,
  rootId: string | null,
  host: WorkspaceHost,
  onMoved?: (targetId: string | null) => void,
) {
  const entries = useWorkspaceStore.getState().workspace.entries;
  const parentId = targetId ?? rootId;
  const moving = ids.filter(
    (id) => id !== parentId && !(parentId && isDescendant(entries, parentId, id)),
  );
  if (!moving.length) return;
  void runEntryWork(async () => {
    try {
      for (const id of moving) await updateEntry(id, { parentId }, host);
    } finally {
      await useWorkspaceStore.getState().refresh();
    }
    onMoved?.(targetId);
  });
}

export function importDroppedFiles(
  files: File[],
  targetId: string | null,
  rootId: string | null,
  onMoved?: (targetId: string | null) => void,
) {
  void runEntryWork(async () => {
    const paths = localPathsOf(files);
    if (paths.length)
      await workspaceClient.importDroppedFiles({ parentId: targetId ?? rootId, paths });
    await useWorkspaceStore.getState().refresh();
    onMoved?.(targetId);
  });
}

export function importFromDialog(parentId: string | null) {
  void runEntryWork(async () => {
    await workspaceClient.importFiles(parentId);
    await useWorkspaceStore.getState().refresh();
  });
}

export function promoteEntry(id: string, host: WorkspaceHost, onOpenProject: (id: string) => void) {
  void runEntryWork(async () => {
    const result = await updateEntry(id, { kind: 'project' }, host);
    await useWorkspaceStore.getState().refresh();
    onOpenProject(result.id);
  });
}
