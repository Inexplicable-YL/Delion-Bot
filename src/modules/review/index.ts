import { defineModule } from '../../app/module';
import { readUncommittedChanges, readUncommittedFileChange } from '../../core/agent/files/changes';
import {
  chatTurnReverted,
  compareChatFileVersions,
  editChatFileHistory,
  listChatFileHistory,
  readChatFileSnapshot,
  restoreChatFileVersion,
  revertChatTurn,
  watchChatFiles,
} from '../../core/agent/files/chat-files';
import {
  applyCommitAction,
  comparisonBase,
  gitGraph,
  syncGitBranch,
} from '../../core/agent/files/project-git';
import {
  compareProjectFileVersions,
  editProjectFileTimeline,
  projectCommitUrl,
  projectTurnRevertState,
  readProjectCommit,
  readProjectCommitFile,
  readProjectFileSnapshot,
  readProjectFileVersion,
  restoreProjectFileVersion,
  revertProjectTurn,
  watchProjectHistory,
} from '../../core/agent/files/project-history';
import {
  chatFileTimeline,
  projectFileTimeline,
  readChatFileVersionChange,
} from '../../core/agent/session/files';
import { live } from '../../core/agent/session/live';
import { row } from '../../core/agent/session/store';
import { emit, hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { reviewContract } from './contract';

function localProjectDirectory(projectId: string): string {
  const projects = hostPorts().projects;
  const directory = projects.find(projectId)?.path;
  if (!directory) throw new Error('项目目录不存在');
  if (projects.remoteOf(projectId)) throw new Error('远程项目暂不支持变更审阅');
  return directory;
}

export { reviewContract };

export const reviewModule = defineModule({
  id: 'review',
  ipc: implement(reviewContract, {
    readUncommittedChanges: (projectId) => readUncommittedChanges(localProjectDirectory(projectId)),
    readUncommittedFileChange: ({ projectId, path }) =>
      readUncommittedFileChange(localProjectDirectory(projectId), path),
    fileTimeline: ({ path }) => chatFileTimeline(path),
    fileTimelineFiles: async () => {
      const sessions = hostPorts()
        .database()
        .prepare('SELECT id, title FROM sessions WHERE project_id IS NULL AND parent_id IS NULL')
        .all() as { id: string; title: string }[];
      const titles = new Map(sessions.map(({ id, title }) => [id, title]));
      const files = await listChatFileHistory(new Set(titles.keys()));
      return files.map(({ sessionId, path, file, deleted }) => ({
        path,
        file,
        deleted,
        title: titles.get(sessionId) || '新对话',
      }));
    },
    editFileTimeline: ({ sessionId, path, eventId, name }) => {
      row(sessionId);
      return editChatFileHistory(sessionId, path, eventId, name);
    },
    restoreFileVersion: ({ sessionId, path, eventId }) => {
      row(sessionId);
      return restoreChatFileVersion(sessionId, path, eventId);
    },
    turnRevertState: async ({ sessionId, turnId }) => {
      const meta = row(sessionId);
      if (meta.parent_id) return 'unsupported';
      if (meta.project_id === null)
        return (await chatTurnReverted(sessionId, turnId)) ? 'reverted' : 'available';
      if (hostPorts().projects.remoteOf(meta.project_id)) return 'unsupported';
      return projectTurnRevertState(meta.project_id, turnId);
    },
    revertTurn: ({ sessionId, turnId }) => {
      const meta = row(sessionId);
      if (meta.parent_id) throw new Error('子会话不支持撤销改动');
      if (live.get(sessionId)?.run) throw new Error('请等待当前回答完成后再撤销');
      return meta.project_id === null
        ? revertChatTurn(sessionId, turnId)
        : revertProjectTurn(meta.project_id, turnId);
    },
    readFileSnapshot: ({ sessionId, path, eventId }) => {
      row(sessionId);
      return readChatFileSnapshot(sessionId, path, eventId);
    },
    compareFileVersions: ({ sessionId, path, eventId, toEventId }) => {
      row(sessionId);
      return compareChatFileVersions(sessionId, path, eventId, toEventId);
    },
    readFileVersion: ({ sessionId, fromEventId, toEventId, path }) =>
      readChatFileVersionChange(sessionId, fromEventId, toEventId, path),
    projectGraph: ({ projectId, limit, allBranches }) =>
      gitGraph(localProjectDirectory(projectId), limit, allBranches),
    syncGitBranch: ({ projectId, action }) =>
      syncGitBranch(localProjectDirectory(projectId), action),
    projectTimeline: ({ projectId, path, limit }) => projectFileTimeline(projectId, path, limit),
    readProjectFileVersion: ({ projectId, path, fromEventId, toEventId }) =>
      readProjectFileVersion(projectId, path, fromEventId, toEventId),
    readProjectFileSnapshot: ({ projectId, path, eventId }) =>
      readProjectFileSnapshot(projectId, path, eventId),
    compareProjectFileVersions: ({ projectId, path, from, to }) =>
      compareProjectFileVersions(projectId, path, from, to),
    restoreProjectFileVersion: ({ projectId, path, eventId }) =>
      restoreProjectFileVersion(projectId, path, eventId),
    editProjectFileTimeline: ({ projectId, path, eventId, name }) =>
      editProjectFileTimeline(projectId, path, eventId, name),
    applyCommitAction: ({ projectId, hash, action }) =>
      applyCommitAction(localProjectDirectory(projectId), hash, action),
    comparisonBase: ({ projectId, hash, ref, mergeBase }) =>
      comparisonBase(localProjectDirectory(projectId), hash, ref, mergeBase),
    readProjectCommit: ({ projectId, hash, base }) => readProjectCommit(projectId, hash, base),
    readProjectCommitFile: ({ projectId, hash, path, oldPath, base }) =>
      readProjectCommitFile(projectId, hash, path, oldPath, base),
    projectCommitUrl: ({ projectId, hash }) => projectCommitUrl(projectId, hash),
  }),
  start: () => {
    const stopChatFiles = watchChatFiles(
      (id) =>
        Boolean(
          hostPorts()
            .database()
            .prepare(
              'SELECT 1 FROM sessions WHERE id=? AND project_id IS NULL AND parent_id IS NULL',
            )
            .get(id),
        ),
      () => emit(reviewContract, 'fileTimeline', undefined),
    );
    const stopProjectHistory = watchProjectHistory(() =>
      emit(reviewContract, 'projectTimeline', undefined),
    );
    return () => {
      stopChatFiles();
      stopProjectHistory();
    };
  },
});
