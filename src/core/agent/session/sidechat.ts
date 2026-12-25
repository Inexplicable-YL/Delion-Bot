import { t as i18nT } from '../../protocol/i18n';
import { recordToolProgress } from './tool-progress';
import { existsSync } from 'node:fs';
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import {
  agentContract,
  type AgentToolResult,
  type ChatAskInput,
  type SidechatView,
  type WorkspaceChat,
} from '../../protocol/agent';
import { agentEnvironment } from '../environment';
import { releaseChatAttachments } from '../files/media';
import { foreignChatPath } from '../files/chat-paths';
import { loadPi, openPiSession, writeSessionFile } from '../pi';
import { verifySessionFile } from './integrity/check';
import { usableLlmProviders } from '../model/providers';
import { streamReply, type ReplyStream } from './stream';
import { live } from './live';
import { projectMessages, recordStoppedRun, snapshot, splitMeta, textOf } from './projection';
import { composePrompt } from './prompt';
import { prepareResume } from './resume';
import { resolvePolicy } from '../sandbox/mode';
import {
  adoptSessionFile,
  readPermissionMode,
  readySelection,
  row,
  writePermissionMode,
} from './store';
import { emit } from '../../ports';

interface Side extends ReplyStream {
  session: AgentSession;
  resumeId?: string;
  providerId: string;
  baseEntryIds: Set<string>;
  run?: { cancelled: boolean; tool?: string; done: Promise<void> };
  steps: Map<string, AgentToolResult>;
  unsubscribe: () => void;
}

const sides = new Map<string, Side>();
const opening = new Map<string, Promise<Side>>();
const closing = new Map<string, Promise<void>>();
let shutdown: Promise<void> | undefined;

function messages(side: Side) {
  return side.session.sessionManager
    .buildSessionProjection()
    .entries.flatMap(({ sourceEntry, messages }) =>
      side.baseEntryIds.has(sourceEntry.id) ? [] : messages,
    );
}

function view(parentId: string, side: Side): SidechatView {
  return {
    parentId,
    running: Boolean(side.run),
    resumeId: side.resumeId,
    activeTool: side.run?.tool,
    messages: projectMessages(messages(side), side.steps, Boolean(side.run)),
  };
}

function publish(parentId: string, side: Side) {
  delete side.cursor;
  emit(agentContract, 'sidechat-update', view(parentId, side));
}

function stream(
  parentId: string,
  side: Side,
  update?: Extract<AgentSessionEvent, { type: 'message_update' }>['assistantMessageEvent'],
) {
  const frame = streamReply(side, parentId, side.run?.tool, update, () => {
    const current = messages(side);
    const partial = side.session.state.streamingMessage;
    if (partial) current.push(partial);
    return projectMessages(current, side.steps, true).at(-1);
  });
  if (frame) emit(agentContract, 'sidechat-stream', frame);
}

function onEvent(parentId: string, side: Side, event: AgentSessionEvent) {
  if ('parentToolCallId' in event && event.parentToolCallId) return;
  switch (event.type) {
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end': {
      recordToolProgress(side.steps, side.run, event);
      if (event.type === 'tool_execution_update') stream(parentId, side);
      else publish(parentId, side);
      break;
    }
    case 'message_update':
      stream(parentId, side, event.assistantMessageEvent);
      break;
    case 'message_end':
      queueMicrotask(() => publish(parentId, side));
      break;
  }
}

async function sidechatSource(id: string) {
  const meta = row(id);
  const { selection } = readySelection(meta);
  const entry = live.get(id);
  if (!entry && meta.file) verifySessionFile({ sessionId: id, file: meta.file, source: 'open' });
  const sessionManager =
    entry?.session.sessionManager ??
    (existsSync(meta.file) ? (await loadPi()).SessionManager.open(meta.file) : null);
  let branch = sessionManager?.getBranch() ?? [];
  const turnId = entry?.run?.id;
  const asking = turnId
    ? branch.findIndex(
        (item) =>
          item.type === 'message' &&
          item.message.role === 'user' &&
          splitMeta(textOf(item.message.content)).meta.turnId === turnId,
      )
    : -1;
  if (asking >= 0) branch = branch.slice(0, asking);
  const cwd = resolvePolicy(meta).cwd;
  return { meta, cwd, selection, branch };
}

async function createSide(parentId: string): Promise<Side> {
  const { meta, cwd, selection, branch } = await sidechatSource(parentId);
  const pi = await loadPi();
  const inMemory = pi.SessionManager.inMemory(
    cwd,
    meta.file ? { parentSession: meta.file } : undefined,
    branch,
  );
  const session = await openPiSession({
    reminderFramework: 'sidechat',
    systemReminders: () => ({ workspace: meta.project_id ? 'project' : 'chat' }),
    cwd,
    inMemory,
    selection,
    ...(await agentEnvironment().sessionOptions(meta.project_id, cwd, {
      sessionId: parentId,
    })),
    ...(meta.project_id === null && {
      beforeTool: async ({ input }) =>
        foreignChatPath(JSON.stringify(input), parentId)
          ? 'This path belongs to another chat session. Use the directories listed for this chat.'
          : undefined,
    }),
  });
  const side: Side = {
    session,
    providerId: selection.provider.id,
    baseEntryIds: new Set(session.sessionManager.getBranch().map(({ id }) => id)),
    steps: new Map(),
    streamedAt: 0,
    unsubscribe: () => {},
  };
  side.unsubscribe = session.subscribe((event) => onEvent(parentId, side, event));
  return side;
}

export async function openSidechat(parentId: string): Promise<SidechatView> {
  if (row(parentId).archived) throw new Error(i18nT('core.please_restore_the_archived'));
  if (shutdown || closing.has(parentId)) throw new Error(i18nT('core.side_question_is_closing'));
  const existing = sides.get(parentId);
  if (existing) {
    delete existing.cursor;
    return view(parentId, existing);
  }
  let pending = opening.get(parentId);
  if (!pending) {
    pending = createSide(parentId).finally(() => opening.delete(parentId));
    opening.set(parentId, pending);
  }
  const side = await pending;
  if (shutdown || closing.has(parentId)) throw new Error(i18nT('core.side_question_is_closing'));
  if (row(parentId).archived) throw new Error(i18nT('core.please_restore_the_archived'));
  sides.set(parentId, side);
  return view(parentId, side);
}

function requireSide(parentId: string): Side {
  const side = sides.get(parentId);
  if (!side) throw new Error(i18nT('core.comments_are_closed'));
  return side;
}

export async function askSidechat(
  parentId: string,
  input: ChatAskInput | { resumeId: string },
): Promise<SidechatView> {
  const meta = row(parentId);
  if (meta.archived) throw new Error(i18nT('core.please_restore_the_archived'));
  const side = requireSide(parentId);
  if (side.run) throw new Error(i18nT('core.please_wait_for_the_4'));
  if (!usableLlmProviders().some(({ id }) => id === side.providerId))
    throw new Error(i18nT('core.model_provider_is_disabled'));
  if ('resumeId' in input && input.resumeId !== side.resumeId)
    throw new Error(i18nT('core.no_stopped_run'));
  const request =
    'resumeId' in input ? prepareResume(side.session, input.resumeId) : composePrompt(input, meta);
  let finish!: () => void;
  const run = { cancelled: false, done: new Promise<void>((resolve) => (finish = resolve)) };
  delete side.resumeId;
  side.run = run;
  publish(parentId, side);
  try {
    if ('start' in request) await request.start();
    else
      await side.session.prompt(
        request.prompt,
        request.images.length ? { images: request.images } : undefined,
      );
  } finally {
    if ('attachments' in input) releaseChatAttachments(input.attachments);
    if (run.cancelled && sides.get(parentId) === side)
      side.resumeId = recordStoppedRun(side.session.sessionManager, request.turnId);
    side.run = undefined;
    side.steps.clear();
    if (sides.get(parentId) === side) publish(parentId, side);
    finish();
  }
  return view(parentId, side);
}

export function cancelSidechat(parentId: string) {
  const side = sides.get(parentId);
  if (side?.run) side.run.cancelled = true;
  void side?.session.abort();
}

export function sidechatBusy(parentId: string): boolean {
  return Boolean(sides.get(parentId)?.run || opening.has(parentId));
}

export function closeSidechat(parentId: string): Promise<void> {
  const pending = closing.get(parentId);
  if (pending) return pending;
  const done = disposeSidechat(parentId).finally(() => closing.delete(parentId));
  closing.set(parentId, done);
  return done;
}

async function disposeSidechat(parentId: string) {
  const side = sides.get(parentId) ?? (await opening.get(parentId)?.catch(() => undefined));
  if (!side) return;
  sides.delete(parentId);
  const run = side.run;
  try {
    if (run) {
      run.cancelled = true;
      await side.session.abort();
      await run.done;
    }
  } finally {
    side.unsubscribe();
    side.session.dispose();
    emit(agentContract, 'sidechat-closed', { parentId });
  }
}

export async function keepSidechat(parentId: string): Promise<WorkspaceChat> {
  const side = requireSide(parentId);
  if (side.run) throw new Error(i18nT('core.please_wait_for_the_4'));
  if (!messages(side).length) throw new Error(i18nT('core.there_is_no_content'));
  const sessionManager = side.session.sessionManager;
  const header = sessionManager.getHeader();
  if (!header) throw new Error(i18nT('core.question_record_missing_session'));
  const file = writeSessionFile(header, sessionManager.getEntries());
  const adopted = adoptSessionFile(row(parentId), file, i18nT('core.side_question'));
  writePermissionMode(adopted, readPermissionMode(parentId));
  const chat = snapshot(adopted);
  await closeSidechat(parentId);
  return chat;
}

export function hasSidechats(): boolean {
  return sides.size > 0 || opening.size > 0 || closing.size > 0;
}

export function shutdownSidechats(): Promise<void> {
  if (shutdown) return shutdown;
  const ids = new Set([...sides.keys(), ...opening.keys(), ...closing.keys()]);
  shutdown = Promise.allSettled([...ids].map(closeSidechat))
    .then((results) => {
      for (const result of results)
        if (result.status === 'rejected')
          console.error(i18nT('core.failed_to_close_aside'), result.reason);
    })
    .finally(() => {
      shutdown = undefined;
    });
  return shutdown;
}
