import { posix } from 'node:path';
import { defineModule } from '../../app/module';
import {
  closeHelper,
  helperSession,
  helperStates,
  onHelperState,
  retryHelper,
} from '../../core/remote/helper';
import { onRemoteChange } from '../../core/remote/events';
import { emit } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { remotesContract } from './contract';
import { remotesSchema } from './data/schema';
import { pickKeyFile } from './main/actions';
import {
  browseRemote,
  configHostCandidates,
  createRemoteDirectory,
  listRemotes,
  prepareRemote,
  probeConnection,
  remoteById,
  removeRemote,
  saveRemote,
  targetOf,
} from './main/api';
import { readRemoteDocument, saveRemoteDocument } from './main/documents';
import { importRemoteProject } from './main/projects';
import {
  downloadRemote,
  listRemote,
  openRemote,
  remotePathIn,
  remoteReferences,
  remoteTargetOf,
  uploadRemote,
  watchRemote,
} from './main/project-files';
import {
  closeTargetPortTunnels,
  closeRemotePort,
  openRemotePort,
  remotePortsState,
} from './main/ports';

export { registerRemoteProjectCleanup } from './main/api';
export { remoteById, remoteJoin, targetOf, withinRemoteRoot } from './main/api';
export { readRemoteDocument, remoteDocumentMime } from './main/documents';
export { importRemoteProject, projectsPort, remoteProjectOf } from './main/projects';
export { remotePathIn, remoteReferences, remoteTargetOf } from './main/project-files';
export {
  closeAllPortTunnels,
  closeRemotePort,
  openRemotePort,
  remotePortsState,
} from './main/ports';
export {
  closeRemoteOpens,
  downloadRemoteFile,
  openRemoteFile,
  uploadLocalFile,
} from './main/transfer';

const targetById = (id: string) => targetOf(remoteById(id));

export const remotesModule = defineModule({
  id: 'remotes',
  schema: remotesSchema,
  ipc: implement(remotesContract, {
    list: listRemotes,
    save: saveRemote,
    remove: removeRemote,
    probe: probeConnection,
    browse: ({ draft, path }) => browseRemote(draft, path),
    mkdir: ({ draft, parent, name }) => createRemoteDirectory(draft, parent, name),
    pickKey: pickKeyFile,
    configHosts: configHostCandidates,
    prepare: (draft) =>
      prepareRemote(draft, (progress) => emit(remotesContract, 'setupProgress', progress)),
    helperStates,
    tasks: (id) => helperSession(targetById(id)).listTasks(),
    cancelTask: ({ remoteId, taskId }) => helperSession(targetById(remoteId)).cancelTask(taskId),
    disconnect: (id) => {
      const target = targetById(id);
      closeTargetPortTunnels(target);
      closeHelper(target);
    },
    retry: (id) => retryHelper(targetById(id)),
    importProject: ({ remoteId, path, name }) => importRemoteProject(remoteId, path, name),
    listDirectory: ({ projectId, path }) => listRemote(projectId, path),
    readDocument: ({ projectId, path }) => {
      const { target, root } = remoteTargetOf(projectId);
      return readRemoteDocument(projectId, target, remotePathIn(root, path));
    },
    saveDocument: ({ projectId, path, text, revision }) => {
      const { target, root } = remoteTargetOf(projectId);
      return saveRemoteDocument(
        projectId,
        target,
        root,
        remotePathIn(root, posix.normalize(path)),
        text,
        revision,
      );
    },
    downloadFile: ({ projectId, path }) => downloadRemote(projectId, path),
    openFile: ({ projectId, path }) => openRemote(projectId, path),
    uploadFiles: ({ projectId, directory, paths }) => uploadRemote(projectId, directory, paths),
    ports: (projectId) => remotePortsState(remoteTargetOf(projectId).target),
    openPort: async ({ projectId, port }) => ({
      localPort: await openRemotePort(remoteTargetOf(projectId).target, port),
    }),
    closePort: ({ projectId, port }) => closeRemotePort(remoteTargetOf(projectId).target, port),
    watchDirectories: ({ projectId, paths }) => watchRemote(projectId, paths),
    references: remoteReferences,
  }),
  start() {
    for (const connection of listRemotes()) void retryHelper(targetOf(connection));
  },
  register() {
    onHelperState((states) => emit(remotesContract, 'helperState', states));
    onRemoteChange((path) => emit(remotesContract, 'changed', path));
  },
});
