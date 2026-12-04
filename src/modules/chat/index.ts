import { defineModule } from '../../app/module';
import { lstatSync, mkdirSync, statSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { deleteChatCommand, saveChatCommand } from '../../core/agent/chat-commands';
import { getProjectChatContext, setProjectChatContext } from '../../core/agent/instruction';
import { stageChatMedia } from '../../core/agent/media';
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
  chatSessionDirectory,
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
} from '../../core/agent/session/projection';
import { exportSession } from '../../core/agent/session-export';
import { hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import {
  deleteSessionLayout,
  hasVsCode,
  importWorkspaceFiles,
  registerPreviewHost,
  workspaceFilePath,
} from '../workspace';
import { chatContract } from './contract';
import { projectFileSessions } from './main/project-file-sessions';
import { decidePermissionRequest, permissionRequests } from './main/permission-requests';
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
  readReferenceFile,
  referenceFileInfo,
  referenceFilePath,
} from './main/reference-file';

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
  if (!hostPorts().projects.find(projectId)) throw new Error('项目不存在');
  const context = setProjectChatContext(projectId, patch);
  invalidateSessions();
  return context;
}

function sessionUploads(id: string) {
  const session = row(id);
  if (session.project_id || session.parent_id) throw new Error('此会话不支持上传附件');
  const directory = chatSessionDirectory(id);
  if (!lstatSync(directory).isDirectory()) throw new Error('附件目录不可用');
  return join(directory, 'uploads');
}

export { chatContract };
export { requestChatPermission } from './main/permission-requests';
export { notifyAwaitingAnswer } from './main/awaiting-answer';

export function liveCompactionTranscript(sessionId: string, streaming = false) {
  const session = live.get(sessionId)?.session;
  return (
    session && projectAfterCompaction(sessionId, session.sessionManager.getBranch(), streaming)
  );
}

export const chatModule = defineModule({
  id: 'chat',
  register: () => {
    registerPreviewHost('reply-image', replyImageResponse);
    registerPreviewHost('chat-media', chatMediaResponse);
  },
  ipc: implement(chatContract, {
    listSessions: ({ projectId, query }) => listSessions(projectId, query, true),
    sessionTitle: (id) => row(id).title,
    projectFileSessions,
    createProjectFileSession: (projectId) => {
      sessionCwd(projectId, null);
      return insertSession(projectId);
    },
    permissionRequests,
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
      return transcript && { ...transcript, history: projectCompactionHistory(branch) };
    }),
    projectContext: getProjectChatContext,
    setProjectInstruction: ({ projectId, instruction }) =>
      updateProjectContext(projectId, { instruction }),
    addProjectFiles: async ({ projectId, files }) => {
      if (hostPorts().projects.remoteOf(projectId)) throw new Error('远程项目无法引用本机文件');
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
          throw new Error('请选择可读取的文件');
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
    uploadAttachments: async ({ sessionId, paths }) => {
      const uploads = sessionUploads(sessionId);
      const owner = hostPorts().workspaceClient();
      const sources = paths ?? (owner ? await hostPorts().desktop.pickFiles(owner) : []);
      if (!sources.length) return [];
      if (
        sources.some(
          (path) => !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile(),
        )
      )
        throw new Error('请选择可读取的文件');
      mkdirSync(uploads, { recursive: true });
      if (!lstatSync(uploads).isDirectory()) throw new Error('附件目录不可用');
      return importWorkspaceFiles(uploads, sources).map(({ id }) => id);
    },
    stageUpload: async ({ sessionId, path }) => {
      const uploads = sessionUploads(sessionId);
      if (!lstatSync(uploads).isDirectory()) throw new Error('附件目录不可用');
      const [root, source] = await Promise.all([realpath(uploads), realpath(path)]);
      const within = relative(root, source);
      if (!within || isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`))
        throw new Error('请选择当前会话的附件');
      const file = await open(source, 'r');
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error('请选择文件');
        if (info.size > CHAT_DOCUMENT_MAX_BYTES) throw new Error('附件超过 128 MiB 上限');
        return stageChatMedia(basename(path), await file.readFile());
      } finally {
        await file.close();
      }
    },
    remove: withPi(async (id) => {
      if (!archivedSessions().some((session) => session.id === id))
        throw new Error('请先归档，再从设置中永久删除');
      await deleteSession(id);
      deleteSessionLayout(id);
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
  }),
});
