import { t as i18nT } from '../protocol/i18n';
import { AGENT_PROTOCOL_VERSION, agentContract } from '../protocol/agent';
import { implement } from '../protocol/contract';
import { listChatCommands } from './session/chat-commands';
import { readChatMediaPreview, releaseChatMedia, stageChatMedia } from './files/media';
import { usableLlmProviders } from './model/providers';
import {
  forkSession,
  newSession,
  openSession,
  runSessionCommand,
  setSessionEffort,
  setSessionModel,
  setSessionPermissionMode,
} from './session/commands';
import {
  listSessionTurnChanges,
  readSessionTurnChanges,
  readSessionTurnFileChange,
} from './session/files';
import { takeRestoredInput, withdrawQueued } from './session/input-queue';
import { askSession, cancelRun, resumeRun } from './session/run';
import { listSessions } from './session/store';
import {
  askSidechat,
  cancelSidechat,
  closeSidechat,
  keepSidechat,
  openSidechat,
} from './session/sidechat';
import { stopForegroundSubagent } from './tasks/subagent';
import { stopUserTask } from './tasks/tasks';

export const agentProtocol = implement(agentContract, {
  handshake: ({ protocolVersion }) => {
    if (protocolVersion !== AGENT_PROTOCOL_VERSION)
      throw new Error(
        i18nT('core.the_protocol_versions_are', {
          value0: AGENT_PROTOCOL_VERSION,
          value1: protocolVersion,
        }),
      );
    return { protocolVersion: AGENT_PROTOCOL_VERSION };
  },
  'list-sessions': ({ projectId, query }) => listSessions(projectId, query),
  'create-session': ({ projectId }) => newSession(projectId),
  'open-session': ({ sessionId }) => openSession(sessionId),
  ask: ({ sessionId, ...input }) => askSession(sessionId, input),
  'cancel-run': ({ sessionId }) => cancelRun(sessionId),
  'resume-run': ({ sessionId, resumeId }) => resumeRun(sessionId, resumeId),
  'withdraw-queued': ({ sessionId }) => withdrawQueued(sessionId),
  'take-restored-input': ({ sessionId }) => takeRestoredInput(sessionId),
  'stop-task': ({ sessionId, taskId }) => {
    if (!stopForegroundSubagent(sessionId, taskId)) stopUserTask(sessionId, taskId);
  },
  fork: ({ sessionId, entryId }) => forkSession(sessionId, entryId),
  'list-models': () => usableLlmProviders().map(({ id, name, models }) => ({ id, name, models })),
  'set-model': ({ sessionId, providerId, model }) => setSessionModel(sessionId, providerId, model),
  'set-effort': ({ sessionId, level }) => setSessionEffort(sessionId, level),
  'set-permission-mode': ({ sessionId, mode }) => setSessionPermissionMode(sessionId, mode),
  'list-commands': () => listChatCommands(),
  'run-command': ({ sessionId, name, args }) => runSessionCommand(sessionId, name, args),
  'open-sidechat': ({ parentId }) => openSidechat(parentId),
  'ask-sidechat': ({ parentId, ...input }) => askSidechat(parentId, input),
  'cancel-sidechat': ({ parentId }) => cancelSidechat(parentId),
  'resume-sidechat': ({ parentId, resumeId }) => askSidechat(parentId, { resumeId }),
  'close-sidechat': ({ parentId }) => closeSidechat(parentId),
  'keep-sidechat': ({ parentId }) => keepSidechat(parentId),
  'stage-media': ({ name, bytes }) => {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return stageChatMedia(name, Buffer.from(view.buffer, view.byteOffset, view.byteLength));
  },
  'read-media-preview': ({ id }) => readChatMediaPreview(id),
  'release-media': ({ ids }) => releaseChatMedia(ids),
  'list-turn-changes': ({ sessionId }) => listSessionTurnChanges(sessionId),
  'read-turn-changes': ({ sessionId, turnId, includeStats }) =>
    readSessionTurnChanges(sessionId, turnId, includeStats),
  'read-turn-file-change': ({ sessionId, turnId, path }) =>
    readSessionTurnFileChange(sessionId, turnId, path),
});
