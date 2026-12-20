import { t as i18nT } from '../../../core/protocol/i18n';
import { basename } from 'node:path';
import { dialog, shell } from 'electron';
import { listRemoteDirectory, remoteFileIndex } from '../../../core/remote/operations';
import { notifyRemoteChange } from '../../../core/remote/events';
import { watchRemoteProject } from '../../../core/remote/watch';
import { remoteById, remoteJoin, targetOf, withinRemoteRoot } from './api';
import { remoteProjectOf } from './projects';
import { downloadRemoteFile, openRemoteFile, uploadLocalFile } from './transfer';

const REMOTE_REFERENCE_LIMIT = 3000;

export function remoteTargetOf(projectId: string) {
  const root = remoteProjectOf(projectId);
  if (!root) throw new Error(i18nT('remotes.this_project_is_not'));
  return {
    target: targetOf(remoteById(root.remoteId)),
    root: root.path.replace(/\/+$/, '') || '/',
  };
}

export function remotePathIn(root: string, value: string) {
  const path = value.replace(/\/+$/, '') || '/';
  if (!withinRemoteRoot(root, path)) throw new Error(i18nT('remotes.only_paths_within_the'));
  return path;
}

export async function listRemote(projectId: string, path: string) {
  const { target, root } = remoteTargetOf(projectId);
  const wanted = remotePathIn(root, path);
  const entries = await listRemoteDirectory(target, wanted);
  return entries
    .map((entry) => ({ ...entry, path: remoteJoin(wanted, entry.name) }))
    .sort((left, right) =>
      left.directory === right.directory
        ? left.name.localeCompare(right.name)
        : Number(right.directory) - Number(left.directory),
    );
}

export async function downloadRemote(projectId: string, path: string) {
  const { target, root } = remoteTargetOf(projectId);
  const wanted = remotePathIn(root, path);
  const result = await dialog.showSaveDialog({
    title: i18nT('remotes.download_to_local'),
    defaultPath: basename(wanted),
  });
  if (result.canceled || !result.filePath) return null;
  await downloadRemoteFile(target, wanted, result.filePath);
  shell.showItemInFolder(result.filePath);
  return result.filePath;
}

export async function uploadRemote(projectId: string, directory: string, paths: string[] | null) {
  const { target, root } = remoteTargetOf(projectId);
  const wanted = remotePathIn(root, directory);
  const chosen =
    paths ??
    (
      await dialog.showOpenDialog({
        title: i18nT('remotes.upload_to_remote'),
        properties: ['openFile', 'multiSelections'],
      })
    ).filePaths;
  if (!chosen.length) return [];
  const written: string[] = [];
  for (const local of chosen) written.push(await uploadLocalFile(target, local, wanted));
  notifyRemoteChange(wanted);
  return written;
}

export async function openRemote(projectId: string, path: string) {
  const { target, root } = remoteTargetOf(projectId);
  await openRemoteFile(target, remotePathIn(root, path));
}

export function watchRemote(projectId: string, paths: string[]) {
  const { target, root } = remoteTargetOf(projectId);
  const wanted = paths
    .map((path) => path.replace(/\/+$/, '') || '/')
    .filter((path) => withinRemoteRoot(root, path));
  return watchRemoteProject({
    projectId,
    target,
    root,
    paths: wanted.includes(root) ? wanted : [root, ...wanted],
  });
}

export async function remoteReferences(projectId: string) {
  const { target, root } = remoteTargetOf(projectId);
  const files = await remoteFileIndex(target, root, REMOTE_REFERENCE_LIMIT);
  return files.map((file) => ({ key: remoteJoin(root, file), title: file }));
}
