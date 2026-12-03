import { defineModule } from '../../app/module';
import { invalidateSessions } from '../../core/agent/session/run';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { registerResourceResolver } from '../../core/capabilities/resources';
import { registerContextDirectory } from '../../core/agent/context-directories';
import { implement } from '../../core/protocol/contract';
import { registerRemoteProjectCleanup } from '../remotes';
import { workspaceContract } from './contract';
import { workspaceSchema } from './data/schema';
import { registerSearchProvider } from '../search';
import {
  chooseDirectory,
  downloadFile,
  downloadFiles,
  openFile,
  openLocal,
  pickImportFiles,
  pickProjectFolder,
  searchLocal,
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
import { workspaceRootDirectory } from './main/storage';
import { loadWorkspaceLayout, saveWorkspaceLayout } from './main/layout';
import { listLocalDirectory, localEntryAncestors, searchLocalWorkspace } from './main/local-tree';
import {
  openProjectDirectory,
  projectBranch,
  projectBranches,
  switchProjectBranch,
} from './main/project';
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
export { deleteSessionLayout } from './main/layout';
export { idSchema } from './main/fields';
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
  schema: workspaceSchema,
  ipc: implement(workspaceContract, {
    state: workspaceState,
    listLocalDirectory,
    searchLocal: ({ rootId, query }) => searchLocal(rootId, query),
    localReferenceFiles: async (cwd) => {
      try {
        return (await searchLocalWorkspace(cwd, '')).filter((item) => item.kind === 'file');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    },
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
    projectBranch,
    projectBranches,
    switchProjectBranch: ({ id, branch }) => switchProjectBranch(id, branch),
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
    openLocal,
    openFile,
    downloadFile,
    downloadFiles,
    chooseDirectory,
    layout: loadWorkspaceLayout,
    saveLayout: ({ owner, layout }) => saveWorkspaceLayout(owner, layout),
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
  },
});
