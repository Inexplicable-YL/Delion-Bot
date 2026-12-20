import { t as i18nT } from '../../../core/protocol/i18n';
import { entry } from './entry';
import { prepareStorage } from './storage';
import { remoteProjectOf } from '../../remotes';
import { workspaceFilePath } from './documents';
import { getLocalWorkspaceState, searchLocalWorkspace } from './local-tree';
import { workspaceContract, type WorkspaceState } from '../contract';
import { dialog, shell } from 'electron';
import { emit, hostPorts } from '../../../core/ports';
import { constants, mkdirSync, watch, type FSWatcher } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

const watchers = new Map<string, FSWatcher>();
let changedTimer: ReturnType<typeof setTimeout> | undefined;
const changedPaths = new Set<string>();
let contentsTimer: ReturnType<typeof setTimeout> | undefined;
const contentsPaths = new Set<string>();

function watchWorkspace(state: WorkspaceState) {
  const shareRoot = join(state.directory, 'chat-share');
  const privacyRoot = join(state.directory, 'chat-sessions');
  try {
    mkdirSync(shareRoot, { recursive: true });
    mkdirSync(privacyRoot, { recursive: true });
  } catch {}
  const roots = new Set([
    join(state.directory, 'workspace'),
    shareRoot,
    privacyRoot,
    ...state.entries
      .filter((item) => item.parentId === null && item.path && !item.remoteId)
      .map((item) =>
        item.kind === 'folder' || item.kind === 'project' ? item.path! : dirname(item.path!),
      ),
  ]);
  for (const root of roots) {
    if (
      [...roots].some((parent) => {
        if (parent === root) return false;
        const suffix = relative(parent, root);
        return (
          !isAbsolute(suffix) &&
          suffix !== '..' &&
          !suffix.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
        );
      })
    )
      roots.delete(root);
  }
  for (const [root, watcher] of watchers) {
    if (roots.has(root)) continue;
    watcher.close();
    watchers.delete(root);
  }
  for (const root of roots) {
    if (watchers.has(root)) continue;
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, (event, file) => {
        const ignoreRules =
          file &&
          (basename(String(file)) === '.gitignore' ||
            /\.git[\\/]info[\\/]exclude$/.test(String(file)));
        if (root === privacyRoot && String(file).split(/[\\/]/)[1] !== 'uploads') return;
        if (
          file &&
          !ignoreRules &&
          String(file)
            .split(/[\\/]/)
            .some((part) => part === '.git' || part === 'node_modules')
        )
          return;
        if (file && /\.(?:docx|pptx|xlsx)$/i.test(String(file))) {
          contentsPaths.add(join(root, String(file)));
          contentsTimer ??= setTimeout(() => {
            contentsTimer = undefined;
            const paths = [...contentsPaths];
            contentsPaths.clear();
            emit(workspaceContract, 'fileContentsChanged', paths);
          }, 200);
        }
        if (event === 'change' && !ignoreRules) return;
        changedPaths.add(file ? join(root, String(file)) : root);
        clearTimeout(changedTimer);
        changedTimer = setTimeout(() => {
          const paths = [...changedPaths];
          changedPaths.clear();
          emit(workspaceContract, 'changed', paths);
        }, 200);
      });
      watcher.on('error', () => {
        watcher.close();
        watchers.delete(root);
      });
      watchers.set(root, watcher);
    } catch {}
  }
}

export async function workspaceState(): Promise<WorkspaceState> {
  const state = await getLocalWorkspaceState();
  watchWorkspace(state);
  return state;
}

const searches = new Map<string, AbortController>();

export async function searchLocal(rootId: string | null, query: string) {
  const key = rootId ?? '';
  searches.get(key)?.abort();
  if (!query.trim()) {
    searches.delete(key);
    return [];
  }
  const controller = new AbortController();
  searches.set(key, controller);
  try {
    return await searchLocalWorkspace(rootId, query, controller.signal);
  } finally {
    if (searches.get(key) === controller) searches.delete(key);
  }
}

export async function pickImportFiles(): Promise<string[]> {
  const picked = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    title: i18nT('workspace.import_local_files'),
  });
  return picked.canceled ? [] : picked.filePaths;
}

export async function pickProjectFolder(): Promise<string | null> {
  const picked = await dialog.showOpenDialog({
    title: i18nT('workspace.select_the_folder_to'),
    properties: ['openDirectory'],
  });
  const path = picked.filePaths[0];
  return picked.canceled || !path ? null : path;
}

export async function openLocal(id: string) {
  prepareStorage();
  const item = entry(id);
  if (item.kind === 'project' && remoteProjectOf(id))
    throw new Error(i18nT('workspace.the_remote_project_is'));
  const path =
    item.kind === 'project' || item.kind === 'folder' ? item.path : await workspaceFilePath(id);
  if (!path) throw new Error(i18nT('workspace.there_is_no_local'));
  if (item.kind === 'project' || item.kind === 'folder') {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
    return;
  }
  shell.showItemInFolder(path);
}

export async function openFile(id: string) {
  prepareStorage();
  const path = await workspaceFilePath(id);
  if (!path) throw new Error(i18nT('workspace.there_is_no_local'));
  const error = await shell.openPath(path);
  if (error) throw new Error(error);
}

export async function downloadFile(id: string) {
  prepareStorage();
  const path = await workspaceFilePath(id);
  const result = await dialog.showSaveDialog({
    title: i18nT('workspace.download_file'),
    defaultPath: basename(path),
  });
  if (result.canceled || !result.filePath) return null;
  await copyFile(path, result.filePath);
  shell.showItemInFolder(result.filePath);
  return result.filePath;
}

export async function downloadFiles(ids: string[]) {
  prepareStorage();
  const paths = await Promise.all(ids.map((id) => workspaceFilePath(id)));
  const result = await dialog.showOpenDialog({
    title: i18nT('workspace.download_to_folder'),
    properties: ['openDirectory', 'createDirectory'],
  });
  const directory = result.filePaths[0];
  if (result.canceled || !directory) return null;
  for (const path of paths) {
    const name = basename(path);
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let copy = 1; ; copy += 1) {
      try {
        await copyFile(
          path,
          join(directory, copy === 1 ? name : `${stem} (${copy})${extension}`),
          constants.COPYFILE_EXCL,
        );
        break;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
      }
    }
  }
  const error = await shell.openPath(directory);
  if (error) throw new Error(error);
  return directory;
}

export async function chooseDirectory() {
  const result = await dialog.showOpenDialog({
    title: i18nT('workspace.the_saving_location_of'),
    defaultPath: hostPorts().paths.storage(),
    properties: ['openDirectory', 'createDirectory'],
  });
  const path = result.filePaths[0];
  if (!result.canceled && path) hostPorts().paths.setStorage(path);
  return hostPorts().paths.storage();
}
