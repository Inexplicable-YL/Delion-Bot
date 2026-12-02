import { defineModule } from '../../app/module';
import { invalidateSessions } from '../../core/agent/session/run';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { registerResourceResolver } from '../../core/capabilities/resources';
import { onRemoteChange } from '../../core/remote/events';
import { emit } from '../../core/ports';
import { registerContextDirectory } from '../../core/agent/context-directories';
import { implement } from '../../core/protocol/contract';
import {
  closeRemotePort,
  openRemoteFile,
  openRemotePort,
  readRemoteDocument,
  registerRemoteProjectCleanup,
  remotePortsState,
} from '../remotes';
import { workspaceContract } from './contract';
import { registerSearchProvider } from '../search';
import {
  chooseDirectory,
  downloadFile,
  downloadFiles,
  downloadRemote,
  listRemote,
  openFile,
  openLocal,
  pickImportFiles,
  pickProjectFolder,
  remotePathIn,
  remoteReferences,
  remoteTargetOf,
  searchLocal,
  uploadRemote,
  watchRemote,
  workspaceState,
} from './main/actions';
import { workspaceDomain } from './main/agent';
import {
  createWorkspaceEntry,
  importWorkspaceFiles,
  linkProjectFolder,
  removeWorkspaceEntry,
  updateWorkspaceEntry,
} from './main/entries';
import { importRemoteProject } from './main/remote-projects';
import { workspaceRootDirectory } from './main/storage';
import { loadWorkspaceLayout, saveWorkspaceLayout } from './main/layout';
import { listLocalDirectory, localEntryAncestors, searchLocalWorkspace } from './main/local-tree';
import { openProjectDirectory } from './main/project';
import { chatSearch, projectSearch } from './main/search';
import { resourceDomain, workspaceResourceResolver } from './main/read-resource';

export {
  createWorkspaceEntry,
  importWorkspaceFiles,
  projectLocation,
  removeWorkspaceEntry,
  updateWorkspaceEntry,
} from './main/entries';
export {
  listLocalDirectory,
  localEntryAncestors,
  searchLocalWorkspace,
  workspaceEntries,
} from './main/local-tree';
export { entry, entryLocalPath } from './main/entry';
export { idSchema } from './main/fields';
export { importRemoteProject, remoteProjectOf, workspaceProjects } from './main/remote-projects';
export {
  readWorkspaceEntry,
  saveNoteImage,
  saveWorkspaceNote,
  workspaceFilePath,
} from './main/documents';
export { readHtmlAsset } from './main/html-assets';
export { openResourceFile } from './main/resources';
export {
  documentHint,
  readDocument,
  resourceDomain,
  workspaceResourceResolver,
} from './main/read-resource';
export { readWorkspaceResource, withResourceFile, type ResourceContent } from './main/resources';
export {
  officeExportPreviewInfo,
  readOfficeExportLink,
  writeOfficeExportLink,
  type OfficeExportLink,
} from './main/office-links';
export { attachContextMenu } from './main/context-menu';
export { availablePath, diskName } from './main/disk-name';
export { localFileFormat, textRevision } from './main/files';
export { hasVsCode, openInVsCode } from './main/project';
export {
  previewFileResponse,
  registerPreviewHost,
  registerPreviewProtocol,
  registerPreviewScheme,
} from './main/preview';

export const workspaceModule = defineModule({
  id: 'workspace',
  ipc: implement(workspaceContract, {
    state: workspaceState,
    listLocalDirectory,
    searchLocal: ({ rootId, query }) => searchLocal(rootId, query),
    localReferenceFiles: async (cwd) =>
      (await searchLocalWorkspace(cwd, '')).filter((item) => item.kind === 'file'),
    localAncestors: localEntryAncestors,
    create: createWorkspaceEntry,
    update: ({ id, patch }) => {
      const result = updateWorkspaceEntry(id, patch);
      invalidateSessions();
      return result;
    },
    remove: async (id) => {
      await removeWorkspaceEntry(id);
      invalidateSessions();
    },
    openProjectDirectory: ({ id, target }) => openProjectDirectory(id, target),
    importFiles: async (parentId) => {
      const paths = await pickImportFiles();
      if (paths.length) importWorkspaceFiles(parentId, paths);
    },
    importDroppedFiles: ({ parentId, paths }) => {
      importWorkspaceFiles(parentId, paths);
    },
    importProjectFolder: async () => {
      const path = await pickProjectFolder();
      return path ? linkProjectFolder(path) : null;
    },
    importRemoteProject: async ({ remoteId, path, name }) => {
      const created = await importRemoteProject(remoteId, path, name);
      invalidateSessions();
      return created;
    },
    listRemoteDirectory: ({ projectId, path }) => listRemote(projectId, path),
    readRemoteDocument: ({ projectId, path }) => {
      const { target, root } = remoteTargetOf(projectId);
      return readRemoteDocument(projectId, target, remotePathIn(root, path));
    },
    downloadRemoteFile: ({ projectId, path }) => downloadRemote(projectId, path),
    openRemoteFile: async ({ projectId, path }) => {
      const { target, root } = remoteTargetOf(projectId);
      await openRemoteFile(target, remotePathIn(root, path));
    },
    uploadRemoteFiles: ({ projectId, directory, paths }) =>
      uploadRemote(projectId, directory, paths),
    remotePorts: (projectId) => remotePortsState(remoteTargetOf(projectId).target),
    openRemotePort: async ({ projectId, port }) => ({
      localPort: await openRemotePort(remoteTargetOf(projectId).target, port),
    }),
    closeRemotePort: ({ projectId, port }) =>
      closeRemotePort(remoteTargetOf(projectId).target, port),
    watchRemoteDirectories: ({ projectId, paths }) => watchRemote(projectId, paths),
    remoteReferences,
    openLocal,
    openFile,
    downloadFile,
    downloadFiles,
    chooseDirectory,
    layout: loadWorkspaceLayout,
    saveLayout: ({ projectId, layout }) => saveWorkspaceLayout(projectId, layout),
  }),
  register() {
    registerCommandDomain(resourceDomain);
    registerCommandDomain(workspaceDomain);
    registerResourceResolver('workspace', workspaceResourceResolver);
    registerContextDirectory({
      id: 'workspace',
      label: 'Workspace files',
      directory: workspaceRootDirectory,
    });
    registerSearchProvider(projectSearch);
    registerSearchProvider(chatSearch);
    registerRemoteProjectCleanup(removeWorkspaceEntry);
    onRemoteChange((path) => emit(workspaceContract, 'remoteChange', path));
  },
});
