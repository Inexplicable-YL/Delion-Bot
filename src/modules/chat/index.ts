import { t as i18nT } from '../../core/protocol/i18n';
import { defineModule } from '../../app/module';
import { sessionTaskHistory } from '../../core/agent/tasks/task-history';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute, normalize } from 'node:path';
import { deleteChatCommand, saveChatCommand } from '../../core/agent/session/chat-commands';
import { getProjectChatContext, setProjectChatContext } from '../../core/agent/prompt/instruction';
import { stageChatMedia } from '../../core/agent/files/media';
import { CHAT_DOCUMENT_MAX_BYTES } from '../../core/protocol/chat-input';
import {
  archiveProjectSessions,
  deleteSession,
  moveSession,
  runLocalSessionCommand,
  updateSessionVisibility,
} from '../../core/agent/session/commands';
import {
  locateSessionFile,
  openSessionFile,
  revealSessionFile,
} from '../../core/agent/session/files';
import {
  archivedSessions,
  insertSession,
  listSessions,
  localCommandReplies,
  preloadPi,
  row,
  sessionCwd,
} from '../../core/agent/session/store';
import { invalidateSessions } from '../../core/agent/session/run';
import { live, sessionBranch } from '../../core/agent/session/live';
import {
  projectAfterCompaction,
  projectCompactionHistory,
  setViewedSessions,
} from '../../core/agent/session/projection';
import { exportSession } from '../../core/agent/session/session-export';
import { hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import {
  deleteSessionLayout,
  hasVsCode,
  registerPreviewHost,
  workspaceFilePath,
} from '../workspace';
import { publishNotificationState } from '../notifications';
import { chatContract } from './contract';
import { removeUpload, sessionUploadPath, uploadAttachments } from './main/attachments';
import { projectFileSessions } from './main/project-file-sessions';
import {
  decidePermissionRequest,
  permissionActivity,
  permissionGrants,
  permissionRequests,
  revokePermissionGrant,
} from './main/permission-requests';
import {
  chatMediaResponse,
  readImagePreview,
  replyImageResponse,
  saveChatImage,
  saveReplyImage,
  stageReplyImage,
} from './main/reply-image';
import {
  openReferenceDirectory,
  openReferenceInVsCode,
  pickReferenceFolder,
  readReferenceFile,
  referenceFileInfo,
  referenceFilePath,
} from './main/reference-file';
import {
  pruneSessionNotices,
  readSessionNotices,
  registerSessionNotices,
} from './main/session-notices';
import {
  deleteFeedback,
  listFeedback,
  retryFeedback,
  startFeedbackService,
  submitFeedback,
} from './main/feedback/service';

function withPi<I, O>(fn: (input: I) => O | Promise<O>): (input: I) => Promise<O> {
  return async (input) => {
    await preloadPi();
    return fn(input);
  };
}

function updateProjectContext(
  projectId: string,
  patch: Parameters<typeof setProjectChatContext>[1],
) {
  if (!hostPorts().projects.find(projectId)) throw new Error(i18nT('chat.project_does_not_exist'));
  const context = setProjectChatContext(projectId, patch);
  invalidateSessions();
  return context;
}

export { chatContract };
export { uploadAttachments } from './main/attachments';
export { requestChatPermission } from './main/permission-requests';
export { notifyAwaitingAnswer } from './main/awaiting-answer';
export { notifyScheduleTask, notifySession, removeScheduleNotices } from './main/session-notices';
export {
  createScheduledChat,
  schedulableChats,
  scheduledChat,
  sendScheduledMessage,
} from './main/scheduled-message';

export function liveCompactionTranscript(sessionId: string) {
  const session = live.get(sessionId)?.session;
  return session && projectAfterCompaction(sessionId, session.sessionManager.getBranch());
}

export const chatModule = defineModule({
  id: 'chat',
  register: () => {
    registerPreviewHost('reply-image', replyImageResponse);
    registerPreviewHost('chat-media', chatMediaResponse);
    registerSessionNotices();
  },
  start: startFeedbackService,
  ipc: implement(chatContract, {
    setViewedSessions,
    taskHistory: sessionTaskHistory,
    listSessions: ({ projectId, query }) => listSessions(projectId, query, true),
    sessionTitle: (id) => row(id).title,
    readSessionNotices,
    projectFileSessions,
    createProjectFileSession: (projectId) => {
      sessionCwd(projectId, null);
      return insertSession(projectId);
    },
    permissionRequests,
    permissionActivity,
    permissionGrants,
    revokePermissionGrant,
    decidePermissionRequest,
    localCommandReplies: (id) => {
      row(id);
      return localCommandReplies(id);
    },
    runLocalCommand: withPi(({ sessionId, name, args }) =>
      runLocalSessionCommand(sessionId, name, args),
    ),
    compactionHistory: withPi((id) => {
      const { branch } = sessionBranch(id);
      const transcript = projectAfterCompaction(id, branch);
      return transcript && { ...transcript, history: projectCompactionHistory(branch, id) };
    }),
    projectContext: getProjectChatContext,
    setProjectInstruction: ({ projectId, instruction }) =>
      updateProjectContext(projectId, { instruction }),
    addProjectFiles: async ({ projectId, files }) => {
      if (hostPorts().projects.remoteOf(projectId))
        throw new Error(i18nT('chat.remote_project_cannot_reference'));
      const owner = hostPorts().workspaceClient();
      const paths =
        files.kind === 'entry'
          ? [await workspaceFilePath(files.id)]
          : files.kind === 'paths'
            ? files.paths
            : owner
              ? await hostPorts().desktop.pickFiles(owner)
              : [];
      const current = getProjectChatContext(projectId);
      if (!paths.length) return current;
      const references = paths.map((path) => {
        if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile())
          throw new Error(i18nT('chat.please_select_a_readable'));
        return normalize(path);
      });
      return updateProjectContext(projectId, {
        files: [...new Set([...current.files, ...references])],
      });
    },
    removeProjectFile: ({ projectId, path }) =>
      updateProjectContext(projectId, {
        files: getProjectChatContext(projectId).files.filter((file) => file !== path),
      }),
    archived: archivedSessions,
    update: withPi(({ id, patch }) => updateSessionVisibility(id, patch)),
    move: withPi(({ id, projectId }) => moveSession(id, projectId)),
    archiveProject: withPi(archiveProjectSessions),
    export: (id) => exportSession(id, hostPorts().workspaceClient()),
    pickReferenceFolder,
    uploadAttachments,
    stageUpload: async ({ sessionId, path }) => {
      const source = await sessionUploadPath(sessionId, path);
      const file = await open(source, 'r');
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error(i18nT('chat.please_select_file'));
        if (info.size > CHAT_DOCUMENT_MAX_BYTES)
          throw new Error(i18nT('chat.attachment_exceeds_128_mib'));
        return stageChatMedia(basename(path), await file.readFile());
      } finally {
        await file.close();
      }
    },
    removeUpload,
    remove: withPi(async (id) => {
      if (!archivedSessions().some((session) => session.id === id))
        throw new Error(i18nT('chat.please_archive_it_before'));
      await deleteSession(id);
      deleteSessionLayout(id);
      pruneSessionNotices();
      publishNotificationState();
    }),
    saveCommand: saveChatCommand,
    deleteCommand: deleteChatCommand,
    locateFile: ({ sessionId, path }) => locateSessionFile(sessionId, path),
    referenceFilePath: ({ sessionId, path }) => referenceFilePath(sessionId, path),
    referenceFileInfo: ({ sessionId, path }) => referenceFileInfo(sessionId, path),
    openReferenceDirectory: ({ sessionId, path }) => openReferenceDirectory(sessionId, path),
    readReferenceFile: ({ sessionId, path }) => readReferenceFile(sessionId, path),
    hasVsCode,
    openInVsCode: ({ sessionId, path }) => openReferenceInVsCode(sessionId, path),
    revealFile: ({ sessionId, path }) => revealSessionFile(sessionId, path),
    openFile: ({ sessionId, path }) => openSessionFile(sessionId, path),
    saveReplyImage: ({ sessionId, image }) => saveReplyImage(sessionId, image),
    imagePreview: readImagePreview,
    stageReplyImage: ({ sessionId, image }) => stageReplyImage(sessionId, image),
    saveChatImage: ({ id, name }) => saveChatImage(id, name),
    feedbackSubmit: submitFeedback,
    feedbackList: listFeedback,
    feedbackRetry: retryFeedback,
    feedbackDelete: deleteFeedback,
  }),
});
