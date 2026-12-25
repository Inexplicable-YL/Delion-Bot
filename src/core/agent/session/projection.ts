import { t as i18nT } from '../../protocol/i18n';
import { activeNotices, readNotices, withNotices } from '../hooks/display';
import { modelError } from '../stream/stream-failure';
import { TASK_NOTICE } from '../tools/execution-facts';
import { projectedUsage } from '../context/context-usage';
import { isSteeringBoundary } from '../stream/stream-steering';
import { verifySessionFile } from './integrity/check';
import { existsSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { AgentSession, SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { z } from 'zod';
import type {
  AgentToolResult,
  ContextUsageView,
  TaskNoticeDetails,
  WorkspaceChat,
} from '../../protocol/agent';
import { emit, hostPorts } from '../../ports';
import { agentContract } from '../../protocol/agent';
import { executionMode } from '../sandbox/mode';
import { runningForegroundSubagents } from '../tasks/subagent';
import { runningTasks } from '../tasks/tasks';
import {
  live,
  liveProjection,
  liveSteps,
  liveThinking,
  publishedMessages,
  publishedRevisions,
  type Live,
  type ThinkingTime,
} from './live';
import { modelChoice, piLoaded, requirePiSync, row, sessionCwd, type ModelChoice } from './store';
import { splitMeta } from './message-input';
import { resumableRun, RESUME_RUN, STOPPED_RUN } from './resume';
import { goalView } from '../goal/goal-budget';
import { GOAL_ROUND, restoredGoal } from '../goal/goal';
import { chatInputLabel } from '../../protocol/chat-input';
import { MCP_INVOKE_TOOL } from '../../capabilities/tool-search';
export { encodeMeta, splitMeta } from './message-input';

type ChatMessage = WorkspaceChat['messages'][number];

export { TASK_NOTICE } from '../tools/execution-facts';

export const THINKING_TIME = 'nisyro-thinking-time';

export const COMPACTION_DETAILS = 'nisyro-compaction-details';

export const TURN_FAILURE = 'nisyro-turn-failure';

const storedCompaction = z.object({
  id: z.string(),
  mode: z.enum(['manual', 'auto']),
  releasedTokens: z.number().optional(),
});

type CompactionHistoryMessage = ChatMessage & {
  compaction?: Omit<z.infer<typeof storedCompaction>, 'id'>;
};

export const thinkingKey = (timestamp: number, contentIndex: number) =>
  `${timestamp}:${contentIndex}`;

const storedThinking = z.record(
  z.string(),
  z.object({ startedAt: z.number(), finishedAt: z.number() }),
);

export function thinkingTimes(
  manager: Pick<SessionManager, 'getBranch'>,
  pending?: ReadonlyMap<string, ThinkingTime>,
): Map<string, ThinkingTime> {
  const times = new Map<string, ThinkingTime>();
  for (const entry of manager.getBranch()) {
    if (entry.type !== 'custom' || entry.customType !== THINKING_TIME) continue;
    const stored = storedThinking.safeParse(entry.data);
    if (stored.success) for (const [key, time] of Object.entries(stored.data)) times.set(key, time);
  }
  for (const [key, time] of pending ?? []) times.set(key, time);
  return times;
}

const storedFailure = z.object({
  turnId: z.string(),
  reason: z.string(),
  at: z.number().optional(),
});

export type TurnFailure = z.infer<typeof storedFailure>;

export function turnFailures(manager: Pick<SessionManager, 'getBranch'>): TurnFailure[] {
  const failures: TurnFailure[] = [];
  for (const entry of manager.getBranch()) {
    if (entry.type !== 'custom' || entry.customType !== TURN_FAILURE) continue;
    const stored = storedFailure.safeParse(entry.data);
    if (stored.success) failures.push(stored.data);
  }
  return failures;
}

function interrupt(reply: ChatMessage, reason: string) {
  reply.interrupted = true;
  const notice = i18nT('core.this_execution_is_interrupted', { value0: reason });
  reply.parts!.push({ type: 'text', text: notice });
  reply.content = reply.content ? `${reply.content}\n\n${notice}` : notice;
}

export const textOf = (content: string | (TextContent | ImageContent)[] | null | undefined) =>
  typeof content === 'string'
    ? content
    : (content ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');

export function entryTurnId(entry: SessionEntry): string | undefined {
  if (entry.type === 'message' && entry.message.role === 'user')
    return splitMeta(textOf(entry.message.content)).meta.turnId;
  if (
    entry.type === 'custom_message' &&
    (entry.customType === TASK_NOTICE || entry.customType === GOAL_ROUND)
  )
    return (entry.details as { turnId?: string } | undefined)?.turnId;
}

export function recordStoppedRun(
  manager: SessionManager,
  turnId: string,
  { readOnly = false, goal = false }: { readOnly?: boolean; goal?: boolean } = {},
) {
  const source = manager
    .getBranch()
    .findLast(
      (item) =>
        (item.type === 'message' && item.message.role === 'user') ||
        (item.type === 'custom_message' && item.customType === GOAL_ROUND),
    );
  if (source && entryTurnId(source) === turnId)
    return manager.appendCustomEntry(STOPPED_RUN, { turnId, readOnly, goal });
}

export const queuedTexts = (steering: readonly string[]) =>
  steering.map((value) => {
    const { text, meta } = splitMeta(value);
    return chatInputLabel(text, meta.tokens);
  });

export function visibleToolCall(name: string, input: unknown) {
  const call = input as { tool_name?: unknown; arguments?: unknown } | undefined;
  return name === MCP_INVOKE_TOOL && typeof call?.tool_name === 'string'
    ? { name: call.tool_name, input: call.arguments ?? {} }
    : { name, input };
}

export function toolOutput(result: {
  content?: (TextContent | ImageContent)[];
  details?: unknown;
}) {
  const image = (result.content ?? []).find((block) => block.type === 'image');
  return {
    text: textOf(result.content ?? []),
    ...(image ? { image: { mimeType: image.mimeType, data: image.data } } : {}),
    ...(result.details !== undefined ? { details: result.details } : {}),
  };
}

export function projectMessages(
  messages: AgentMessage[],
  pending?: Map<string, AgentToolResult>,
  running = false,
  entryIds?: (string | undefined)[],
  thinking?: ReadonlyMap<string, ThinkingTime>,
  failures?: readonly TurnFailure[],
): ChatMessage[] {
  const out: ChatMessage[] = [];
  let reply: ChatMessage | null = null;
  let lastUserAt = 0;
  let lastTurnId: string | undefined;
  const steps = new Map<string, AgentToolResult>();
  for (const [index, message] of messages.entries()) {
    if (isSteeringBoundary(message)) continue;
    const entryId = entryIds?.[index];
    if (message.role === 'user') {
      lastUserAt = message.timestamp;
      const { meta, text } = splitMeta(textOf(message.content));
      lastTurnId = meta.turnId;
      out.push({ role: 'user', content: text, ...meta, startedAt: message.timestamp });
      reply = null;
    } else if (message.role === 'assistant') {
      if (!reply) {
        reply = {
          role: 'assistant',
          content: '',
          parts: [],
          toolResults: [],
          startedAt: lastUserAt || message.timestamp,
          ...(lastTurnId ? { turnId: lastTurnId } : {}),
        };
        out.push(reply);
      }
      for (const [contentIndex, block] of (message.content ?? []).entries()) {
        if (block.type === 'thinking' && block.thinking.trim())
          reply.parts!.push({
            type: 'reasoning',
            text: block.thinking,
            ...thinking?.get(thinkingKey(message.timestamp, contentIndex)),
          });
        else if (block.type === 'text' && block.text) {
          reply.parts!.push({ type: 'text', text: block.text });
          reply.content = reply.content ? `${reply.content}\n\n${block.text}` : block.text;
        } else if (block.type === 'toolCall') {
          const step: AgentToolResult = {
            ...(pending?.get(block.id) ?? {
              id: block.id,
              ...visibleToolCall(block.name, block.arguments),
            }),
          };
          steps.set(block.id, step);
          const last = reply.parts!.at(-1);
          if (last?.type === 'tools') last.results.push(step);
          else reply.parts!.push({ type: 'tools', results: [step] });
          reply.toolResults!.push(step);
        }
      }
      if (message.stopReason === 'aborted') reply.stopped = true;
      if (message.stopReason === 'error') interrupt(reply, modelError(message));
      reply.finishedAt = message.timestamp + (message.durationMs ?? 0);
      if (entryId) reply.entryId = entryId;
    } else if (message.role === 'toolResult') {
      const step = steps.get(message.toolCallId);
      if (step) {
        const program =
          message.toolName === 'run_code'
            ? (message.details as
                | {
                    previews?: Record<string, string>;
                    siteDeployments?: unknown[];
                    todoResult?: unknown;
                  }
                | undefined)
            : undefined;
        step.output = {
          ...toolOutput(message),
          ...(message.nestedCalls &&
            message.toolName !== MCP_INVOKE_TOOL && {
              details: {
                ...message.nestedCalls,
                ...(program && {
                  previews: program.previews,
                  siteDeployments: program.siteDeployments,
                  ...(program.todoResult !== undefined && { todoResult: program.todoResult }),
                }),
              },
            }),
          ...(message.isError ? { isError: true } : {}),
        };
        step.finishedAt = message.timestamp;
      }
      if (entryId && reply) reply.entryId = entryId;
    } else if (
      message.role === 'custom' &&
      (message.customType === GOAL_ROUND || message.customType === RESUME_RUN)
    ) {
      const turnId = (message.details as { turnId: string } | undefined)?.turnId;
      if (turnId && turnId !== lastTurnId) {
        lastTurnId = turnId;
        lastUserAt = message.timestamp;
        reply = null;
      } else if (reply) {
        delete reply.stopped;
        delete reply.interrupted;
      }
    } else if (message.role === 'custom' && message.customType === TASK_NOTICE) {
      const details = message.details as TaskNoticeDetails;
      if (details.turnId) {
        lastUserAt = message.timestamp;
        lastTurnId = details.turnId;
      }
      out.push({
        role: 'assistant',
        content: textOf(message.content),
        parts: [],
        task: details,
        startedAt: message.timestamp,
      });
      reply = null;
    } else if (message.role === 'custom') {
      if (message.display) {
        out.push({
          role: 'assistant',
          content: textOf(message.content),
          startedAt: message.timestamp,
          parts: [],
          extension: { customType: message.customType },
        });
        reply = null;
      }
    } else if (message.role === 'compactionSummary') {
      out.push({
        role: 'assistant',
        content: i18nT('core.the_earlier_conversation_has'),
        parts: [],
        compacted: true,
      });
      reply = null;
    }
  }
  for (const { turnId, reason, at } of failures ?? []) {
    const reply = out.findLast(
      (message) =>
        message.role === 'assistant' &&
        message.turnId === turnId &&
        (at === undefined || message.finishedAt === at) &&
        !message.task &&
        !message.extension &&
        !message.compacted,
    );
    if (reply && !reply.interrupted && !reply.stopped) interrupt(reply, reason);
  }
  const last = out.at(-1);
  if (running && last?.role === 'assistant') {
    delete last.finishedAt;
    delete last.entryId;
  }
  if (running && (last?.role === 'user' || last?.task))
    out.push({
      role: 'assistant',
      content: '',
      parts: [],
      toolResults: [],
      startedAt: lastUserAt,
      ...(lastTurnId ? { turnId: lastTurnId } : {}),
    });
  return out;
}

export function projectLiveMessages(
  id: string,
  messages: AgentMessage[],
  pending: Map<string, AgentToolResult> | undefined,
  thinking: ReadonlyMap<string, ThinkingTime>,
  failures?: readonly TurnFailure[],
): ChatMessage[] {
  const boundary = Math.max(
    messages.findLastIndex(({ role }) => role === 'user'),
    0,
  );
  const cached = liveProjection.get(id);
  const reusable =
    cached &&
    cached.source.length <= boundary &&
    (cached.input === messages ||
      cached.source.every((message, index) => message === messages[index]))
      ? cached
      : { input: messages, source: [], messages: [] };
  const stable =
    boundary > reusable.source.length
      ? {
          input: messages,
          source: messages.slice(0, boundary),
          messages: [
            ...reusable.messages,
            ...projectMessages(
              messages.slice(reusable.source.length, boundary),
              pending,
              false,
              undefined,
              thinking,
              failures,
            ),
          ],
        }
      : reusable;
  liveProjection.set(id, stable);
  return [
    ...stable.messages,
    ...projectMessages(messages.slice(boundary), pending, true, undefined, thinking, failures),
  ];
}

function storedMessages(
  sessionId: string,
  manager: Pick<SessionManager, 'buildSessionProjection' | 'getBranch'>,
): ChatMessage[] {
  const projected = manager
    .buildSessionProjection()
    .entries.flatMap(({ sourceEntry, messages }) =>
      messages.map((message) => ({ sourceEntry, message })),
    );
  return withNotices(
    projectMessages(
      projected.map(({ message }) => message),
      undefined,
      false,
      projected.map(({ sourceEntry }) =>
        sourceEntry.type === 'message' ? sourceEntry.id : undefined,
      ),
      thinkingTimes(manager),
      turnFailures(manager),
    ),
    activeNotices(manager.getBranch(), sessionId),
  );
}

export function projectCompactionHistory(
  branch: SessionEntry[],
  sessionId?: string,
): CompactionHistoryMessage[] {
  const cutoff = branch.findLastIndex(({ type }) => type === 'compaction');
  if (cutoff < 0) return [];
  const entries = branch.slice(0, cutoff + 1);
  const details = new Map<string, z.infer<typeof storedCompaction>>();
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== COMPACTION_DETAILS) continue;
    const parsed = storedCompaction.safeParse(entry.data);
    if (parsed.success) details.set(parsed.data.id, parsed.data);
  }
  const { sessionEntryToContextMessages } = requirePiSync();
  const projected = entries.flatMap((entry) =>
    sessionEntryToContextMessages(entry).map((message) => ({ message, id: entry.id })),
  );
  const compactionEntries = entries.filter((entry) => entry.type === 'compaction').values();
  const history = projectMessages(
    projected.map(({ message }) => message),
    undefined,
    false,
    projected.map(({ id }) => id),
    thinkingTimes({ getBranch: () => branch }),
    turnFailures({ getBranch: () => branch }),
  ).map((message) => {
    if (!message.compacted) return message;
    const entry = compactionEntries.next().value!;
    const detail = details.get(entry.id);
    return {
      ...message,
      entryId: entry.id,
      content: entry.summary,
      startedAt: Date.parse(entry.timestamp),
      ...(detail && { compaction: { mode: detail.mode, releasedTokens: detail.releasedTokens } }),
    };
  });
  return withNotices(history, readNotices(entries, sessionId)) as CompactionHistoryMessage[];
}

export function projectAfterCompaction(id: string, branch: SessionEntry[]) {
  const boundary = branch.findLastIndex(({ type }) => type === 'compaction');
  if (boundary < 0) return null;
  const entry = live.get(id);
  const running = Boolean(entry?.run);
  const projection =
    entry?.session.sessionManager.buildSessionProjection() ??
    requirePiSync().buildSessionProjection(branch);
  const start = projection.entries.findIndex(
    ({ sourceEntry }) => sourceEntry.parentId === branch[boundary]!.id,
  );
  const finalized =
    start < 0
      ? []
      : projection.entries.slice(start).flatMap(({ sourceEntry, messages }) =>
          messages.map((message) => ({
            message,
            id: sourceEntry.type === 'message' ? sourceEntry.id : undefined,
          })),
        );
  const pending = running ? entry!.session.messages.slice(projection.messages.length) : [];
  const partial = entry?.run && entry.session.state.streamingMessage;
  const messages = [...finalized.map(({ message }) => message), ...pending];
  if (partial?.role === 'assistant') messages.push(partial);
  const source =
    messages.length > 0 && messages[0]?.role !== 'user'
      ? branch
          .slice(0, boundary)
          .findLast((item) => item.type === 'message' && item.message.role === 'user')
      : undefined;
  const seed = source?.type === 'message' ? [source.message] : [];
  const suffix = projectMessages(
    [...seed, ...messages],
    running ? liveSteps.get(id) : undefined,
    running,
    [...seed.map(() => undefined), ...finalized.map((item) => item.id)],
    thinkingTimes({ getBranch: () => branch }, liveThinking.get(id)),
    turnFailures({ getBranch: () => branch }),
  ).slice(seed.length);
  return {
    entryId: branch[boundary]!.id,
    messages: withNotices(suffix, readNotices(branch.slice(boundary + 1), id)),
  };
}

type History = Pick<WorkspaceChat, 'messages' | 'goal' | 'resumeId'>;
const recentHistory = new Map<string, { mtime: bigint; size: bigint; history: History }>();

function readHistory(id: string, file: string): History {
  if (!file || !piLoaded()) return { messages: [] };
  try {
    verifySessionFile({ sessionId: id, file, source: 'open' });
    if (!existsSync(file)) return { messages: [] };
    const { mtimeNs: mtime, size } = statSync(file, { bigint: true });
    const cached = recentHistory.get(file);
    if (cached && cached.mtime === mtime && cached.size === size) return cached.history;
    const { SessionManager } = requirePiSync();
    const manager = SessionManager.open(file);
    const history = {
      messages: storedMessages(id, manager),
      goal: goalView(restoredGoal(manager)),
      resumeId: resumableRun(manager.getBranch())?.resumeId,
    };
    recentHistory.clear();
    recentHistory.set(file, { mtime, size, history });
    return history;
  } catch (cause) {
    throw new Error(i18nT('core.unable_to_read_session', { value0: file }), { cause });
  }
}

export function withoutToolImages(message: ChatMessage): ChatMessage {
  const strip = (step: AgentToolResult): AgentToolResult => {
    if (!step.output?.image) return step;
    const { image: _image, ...output } = step.output;
    return { ...step, output };
  };
  const parts = message.parts?.map((part) =>
    part.type === 'tools' ? { ...part, results: part.results.map(strip) } : part,
  );
  return {
    ...message,
    ...(message.toolResults && { toolResults: message.toolResults.map(strip) }),
    ...(parts && { parts }),
  };
}

export function usageOf(entry: Live | undefined): ContextUsageView | null {
  if (!entry) return null;
  const last = entry.session.messages.at(-1);
  if (entry.run?.usage && entry.run.usage.last === last) return entry.run.usage.value;
  const stats = entry.session.getSessionStats();
  const contextUsage = projectedUsage(entry.session, stats.contextUsage, entry.requestView);
  const usage = contextUsageView({ ...stats, contextUsage }, entry.compactedTokens);
  const value = usage && {
    ...usage,
    ...(contextUsage?.estimated && { estimated: true }),
    ...entry.generationMetrics,
  };
  if (entry.run) entry.run.usage = { last, value };
  return value;
}

export function contextUsageView(
  stats: Pick<ReturnType<AgentSession['getSessionStats']>, 'contextUsage' | 'tokens'>,
  compactedTokens?: number,
): ContextUsageView | null {
  const usage = stats.contextUsage;
  if (!usage) return null;
  const estimate =
    usage.tokens === null && compactedTokens !== undefined && usage.contextWindow > 0
      ? {
          tokens: compactedTokens,
          percent: (compactedTokens / usage.contextWindow) * 100,
          estimated: true,
        }
      : null;
  const { input, cacheRead, cacheWrite } = stats.tokens;
  return {
    tokens: usage.tokens,
    contextWindow: usage.contextWindow,
    percent: usage.percent,
    ...estimate,
    ...(cacheRead + cacheWrite > 0 ? { inputTokens: input, cachedTokens: cacheRead } : {}),
  };
}

function modelView(choice: ModelChoice) {
  if (choice.kind === 'ready')
    return {
      configured: true,
      providerId: choice.selection.provider.id,
      providerName: choice.selection.provider.name,
      model: choice.selection.model,
      modelUnavailable: false,
      effortLevels: choice.effortLevels,
      effort: choice.selection.effort,
    };
  if (choice.kind === 'unavailable')
    return {
      configured: true,
      providerId: choice.providerId,
      providerName: choice.providerName,
      model: choice.model,
      modelUnavailable: true,
      effortLevels: [],
      effort: choice.effort,
    };
  return {
    configured: false,
    providerId: null,
    providerName: null,
    model: '',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
  };
}

export function snapshot(id: string): WorkspaceChat {
  const entry = live.get(id);
  const partial = entry?.run && entry.session.state.streamingMessage;
  if (entry?.run) {
    delete entry.run.cursor;
    entry.run.history ??= {
      notices: activeNotices(entry.session.sessionManager.getBranch(), id),
      thinking: thinkingTimes(entry.session.sessionManager),
      failures: turnFailures(entry.session.sessionManager),
    };
    for (const [key, time] of liveThinking.get(id) ?? []) entry.run.history.thinking.set(key, time);
  }
  const meta = row(id);
  let choice: ModelChoice = { kind: 'none' };
  try {
    choice = modelChoice(meta);
  } catch {}
  let cwd: string | null = entry?.cwd ?? null;
  try {
    cwd ??= sessionCwd(meta.project_id, meta.cwd);
  } catch {}
  let permissionMode: WorkspaceChat['permissionMode'] = null;
  try {
    permissionMode = executionMode(meta);
  } catch {}
  return {
    sessionId: id,
    projectId: meta.project_id,
    cwd,
    permissionMode,
    ...modelView(choice),
    contextUsage: usageOf(entry),
    revision: publishedRevisions.get(id) ?? 0,
    ...(entry
      ? {
          goal: goalView(entry.goal),
          resumeId: entry.run
            ? undefined
            : resumableRun(entry.session.sessionManager.getBranch())?.resumeId,
          messages: entry.run
            ? withNotices(
                projectLiveMessages(
                  id,
                  partial?.role === 'assistant'
                    ? [...entry.session.messages, partial]
                    : entry.session.messages,
                  liveSteps.get(id),
                  entry.run.history!.thinking,
                  entry.run.history!.failures,
                ),
                entry.run.history!.notices,
              )
            : storedMessages(id, entry.session.sessionManager),
        }
      : readHistory(id, meta.file)),
    running: Boolean(entry?.run),
    activeTool: entry?.run?.tool,
    ...(entry?.run?.retry && { retry: entry.run.retry }),
    compacting: entry?.session.isCompacting ?? false,
    queued: queuedTexts(entry?.session.getSteeringMessages() ?? []),
    tasks: [...runningTasks(id), ...runningForegroundSubagents(id)],
    ...(meta.parent_id ? { subagent: { parentId: meta.parent_id, description: meta.title } } : {}),
  };
}

export function setViewedSessions(ids: string[]) {
  const { broadcaster } = hostPorts();
  const previous = broadcaster.viewedSessions;
  broadcaster.viewedSessions = new Set(ids);
  for (const id of ids) {
    if (previous?.has(id) || !live.get(id)?.run) continue;
    publishedMessages.delete(id);
    publish(id);
  }
}

export function publish(id: string) {
  if (live.get(id)?.run && hostPorts().broadcaster.viewedSessions?.has(id) === false) return;
  const { messages, revision: base, ...chat } = snapshot(id);
  const previous = publishedMessages.get(id) ?? [];
  const stable = liveProjection.get(id)?.messages;
  let from = stable?.length && previous[stable.length - 1] === stable.at(-1) ? stable.length : 0;
  while (
    from < messages.length &&
    from < previous.length &&
    (messages[from] === previous[from] || isDeepStrictEqual(messages[from], previous[from]))
  )
    from += 1;
  const revision = (base ?? 0) + 1;
  if (live.has(id)) {
    publishedRevisions.set(id, revision);
    publishedMessages.set(id, messages);
  } else {
    publishedRevisions.delete(id);
    publishedMessages.delete(id);
  }
  emit(agentContract, 'session-update', {
    sessionId: id,
    chat: { ...chat, revision },
    base: base ?? 0,
    from,
    messages: messages.slice(from),
  });
}
