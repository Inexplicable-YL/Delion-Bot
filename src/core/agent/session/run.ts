import { enqueueNotice } from '../turn/runner/input/notices';
import { finishSteering, steeringPending } from '../turn/runner/input/ownership';
import { TurnCapture } from '../turn/runner/capture';
import { TurnSettlement } from '../turn/runner/settlement';
import { sessionCompaction } from '../turn/runner/compaction/session';
import { waitingQuestion } from '../turn/execution/question-result';
import { cancelQuestion, scheduleQuestion } from '../turn/runner/question-timeout';
import { observeTurn } from '../turn/runner/report';
import { settleResponse, type TurnStatus } from '../turn/execution/settlement';
import { t as i18nT } from '../../protocol/i18n';
import { storeNotice } from '../hooks/display';
import { SessionHooks } from '../hooks/runner';
import { modelError } from '../stream/stream-failure';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { isFinalReply } from '../../protocol/chat-turn';
import {
  type ChatAskInput,
  type ChatQueuedDraft,
  type PermissionMode,
  type WorkspaceChat,
} from '../../protocol/agent';
import { chatInputLabel } from '../../protocol/chat-input';
import { askUserTool, type QuestionPolicy } from '../../capabilities/ask-user';
import { MCP_INVOKE_TOOL, TOOL_SEARCH_TOOL } from '../../capabilities/tool-search';
import { todoTools } from '../../capabilities/todo';
import { planReview } from '../prompt/plan-mode';
import { hostPorts } from '../../ports';
import * as changes from '../files/changes';
import * as chatFiles from '../files/chat-files';
import * as projectHistory from '../files/project-capture';
import { foreignChatPath } from '../files/chat-paths';
import { agentEnvironment } from '../environment';
import { releaseChatAttachments } from '../files/media';
import { openPiSession, summarizePreferences } from '../pi';

import { personalization, savePersonalization } from '../prompt/instruction';
import { usableLlmProviders } from '../model/providers';
import { taskTool, type RunSubagent, type SubagentResult } from '../tasks/subagent';
import { readOnlySubagent } from '../tasks/subagent-types';
import {
  stopAllTasks,
  stopSessionTasks,
  disposeSessionTasks,
  runningTasks,
  taskControls,
  type TaskNotice,
  type TaskParent,
} from '../tasks/tasks';
import {
  applySelection,
  live,
  liveProjection,
  liveSteps,
  liveThinking,
  publishedMessages,
  publishedRevisions,
  type Live,
  type Run,
} from './live';
import {
  encodeMeta,
  entryTurnId,
  projectMessages,
  publish,
  recordStoppedRun,
  snapshot,
  THINKING_TIME,
  TURN_FAILURE,
  splitMeta,
  textOf,
  turnFailures,
} from './projection';

import { resolveCompactionProfile } from '../context/provider-budget';
import { preparePrompt } from './prompt';
import { fullAccess, resolvePolicy, type ExecutionMode } from '../sandbox/mode';
import { resolveCommandShell } from '../sandbox/command-shell';
import { permissionGates } from '../permissions/policy';
import { gatedTools, subagentTools } from '../permissions/approve-tool';
import {
  isRemoteSession,
  childSessionIds,
  defaultModelChoice,
  readPermissionMode,
  readSubagentType,
  sessionShell,
  readySelection,
  sessionPreferences,
  row,
  compactionModel,
  modelAutoCompaction,
  storeModel,
  storeSessionFile,
  storeTitle,
  writePermissionMode,
} from './store';
import { generateSessionTitles } from './title';
import { removePendingInput } from './inputs';
import { reconcilePendingInputs, steerRun, takeSteers, withdrawQueued } from './input-queue';
import {
  noticeDelivery,
  noticeMessage,
  undeliveredNotices,
  unrecordedTaskNotices,
} from './task-notices';
import { repairDanglingToolResults } from './repair';
import { prepareResume } from './resume';
import { checkpointSession, forgetSession, recordInterruptedCalls } from './integrity/check';
import { beginTurn, interruptRunningTurns, settleTurn } from './turns';
import {
  cleanupRecoveredRemoteTasks,
  listStoredTasks,
  readStoredTask,
  recordTaskCompletion,
  recordTaskProcess,
  recordTaskStart,
  updateTaskState,
} from '../tasks/task-history';
import { reviewToolBlock } from '../prompt/review-guard';
import { trackGoalTask } from '../goal/goal-tasks';
import { exhausted, goalBudgetNotice, stopGoalClock, tickGoal } from '../goal/goal-budget';
import {
  GOAL_ROUND,
  changeGoal,
  goalTools,
  restoredGoal,
  saveGoal,
  beginGoalTime,
  goalMeter,
  limitGoal,
} from '../goal/goal';
import { repeatedGoalReplies, REPEATED_REPLY_LIMIT } from '../goal/goal-stall';
import { goalHandoff, goalRecovery, goalRequestContext } from '../goal/goal-continuation';
import { emptyReply, emptyReplyDisposition, OUTPUT_BUDGET_RETRIES } from '../context/output-limit';
export { emptyReply, OUTPUT_BUDGET_RETRIES };
import { onSessionEvent, touch, runEvent } from './events';

const openingSessions = new Map<string, { opening: Promise<Live>; cancel: AbortController }>();
let closingSessions: Promise<void> | undefined;
const endingHooks = new Map<string, { hooks: SessionHooks; done: Promise<void> }>();

export function sessionOpening(id: string): boolean {
  return openingSessions.has(id);
}

function chatActor(id: string): chatFiles.AgentActor | null {
  const turnId = live.get(id)?.run?.id;
  if (!turnId) return null;
  const parentId = row(id).parent_id;
  const parentTurnId = parentId ? live.get(parentId)?.run?.id : undefined;
  return { kind: 'agent', sessionId: id, turnId, ...(parentTurnId && { parentTurnId }) };
}

export function ensureLive(id: string): Promise<Live> {
  if (closingSessions) return Promise.reject(new Error(i18nT('core.closing_session')));
  if (row(id).archived) return Promise.reject(new Error(i18nT('core.please_restore_the_archived')));
  const existing = live.get(id);
  if (existing) return Promise.resolve(existing);
  const pending = openingSessions.get(id);
  if (pending) return pending.opening;
  const cancel = new AbortController();
  const opening = openLive(id, cancel.signal).finally(() => openingSessions.delete(id));
  openingSessions.set(id, { opening, cancel });
  return opening;
}

async function openLive(id: string, signal: AbortSignal): Promise<Live> {
  const closing = endingHooks.get(id);
  if (closing) {
    await closing.done;
    signal.throwIfAborted();
  }
  const meta = row(id);
  const choice = readySelection(meta);
  const { selection } = choice;
  if (!choice.stored) storeModel(id, selection.provider.id, selection.model, selection.effort);
  const plan = resolvePolicy(meta);
  const cwd = plan.cwd;
  const delegates = !meta.parent_id;
  const agent = readSubagentType(id);
  const readsOnly = () => readOnlySubagent(agent) || live.get(id)?.run?.readOnly === true;
  const remote = meta.project_id ? hostPorts().projects.remoteOf(meta.project_id) : null;
  const chatOwner = meta.project_id === null ? (meta.parent_id ?? id) : null;
  const projectOwner = remote ? null : meta.project_id;
  const parent: TaskParent = {
    id,
    permissionOwner: meta.parent_id ?? id,
    ...(remote && { remoteTarget: remote.target }),
    get readOnly() {
      return readsOnly();
    },
    get backgroundLimit() {
      return sessionPreferences(meta.project_id).backgroundLimit;
    },
    get commandLimits() {
      return sessionPreferences(meta.project_id);
    },
    publish: () => publish(id),
    deliver: (notice, wake) => deliverTaskNotice(id, notice, wake),
    recordStart(task) {
      recordTaskStart(id, task);
      const current = live.get(id);
      if (current) trackGoalTask(current, task, 'start');
    },
    recordCompletion(task) {
      recordTaskCompletion(id, task);
      const current = live.get(id);
      if (current) trackGoalTask(current, task, 'finish');
    },
    recordProcess: (taskId, processId, processStart) =>
      recordTaskProcess(id, taskId, processId, processStart),
    recordState: (taskId, state) => updateTaskState(id, taskId, state),
    readTaskRecord: (taskId) => readStoredTask(id, taskId),
    listTaskRecords: (taskId) => listStoredTasks(id, taskId),
    ...(chatOwner && {
      trackCommand: () => {
        const actor = chatActor(id);
        return actor ? chatFiles.openChatWindow(chatOwner, actor, false) : undefined;
      },
    }),
    ...(projectOwner && {
      trackCommand: () => {
        const actor = chatActor(id);
        return actor ? projectHistory.openProjectWindow(projectOwner, actor) : undefined;
      },
    }),
  };
  const options = await agentEnvironment().sessionOptions(meta.project_id, plan.cwd, {
    sessionId: id,
    taskParent: parent,
  });
  const review = planReview(id);
  const questionPolicy = (): QuestionPolicy => {
    const prefs = sessionPreferences(meta.project_id);
    if (live.get(id)?.goal?.status === 'active')
      return prefs.goalQuestionPolicy === 'skip' ? 'goal-skip' : prefs.goalQuestionPolicy;
    return readPermissionMode(id) === 'plan' ? prefs.planQuestionPolicy : prefs.questionPolicy;
  };
  const extraTools = (mode: ExecutionMode) => {
    const tools = taskControls(parent);
    if (delegates) {
      const task = taskTool(parent, cwd, runSubagent, mode !== 'full');
      tools.push(
        ...gatedTools(permissionGates.subagent[mode], task, id, i18nT('core.promoter_agent')),
        askUserTool(questionPolicy),
        ...todoTools(),
        review.tool,
        ...goalTools(id),
      );
    }
    return tools;
  };
  const { permissions } = options;
  signal.throwIfAborted();
  const requestView = options.requestView ?? {};
  const hooks: SessionHooks | undefined = remote
    ? undefined
    : new SessionHooks(
        id,
        cwd,
        meta.parent_id,
        meta.project_id,
        () => {
          const current = live.get(id)?.session;
          const parent = meta.parent_id ? live.get(meta.parent_id) : undefined;
          const effort = current?.thinkingLevel;
          const shell = sessionShell(meta.parent_id ?? id);
          const full = fullAccess(meta);
          const bashAvailable =
            process.platform === 'win32' &&
            shell === 'auto' &&
            full &&
            existsSync(hostPorts().paths.bash());
          return {
            ...(effort && effort !== 'off' && { effort: { level: effort } }),
            ...(meta.parent_id && {
              agent_id: id,
              agent_type: 'subagent',
              parent_turn_id: parent?.run?.id,
              parent_prompt_id: parent?.hooks?.currentPrompt,
              parent_transcript_path: parent?.session.sessionFile ?? null,
              agent_transcript_path: current?.sessionFile ?? null,
            }),
            model: current?.model?.id ?? selection.model,
            permission_mode: readPermissionMode(meta.parent_id ?? id),
            shell: resolveCommandShell(shell, process.platform === 'win32', full, bashAvailable),
            transcript_path: current?.sessionFile ?? null,
          };
        },
        () => {
          cancelRun(id, 'hook');
        },
        () => {
          const parent = meta.parent_id ? live.get(meta.parent_id) : undefined;
          return {
            current: { id, cwd, messages: live.get(id)?.session.messages ?? [] },
            ...(parent &&
              meta.parent_id && {
                parent: { id: meta.parent_id, cwd: parent.cwd, messages: parent.session.messages },
              }),
          };
        },
        (notice) => {
          const entry = live.get(id);
          if (entry && entry.hooks === hooks) {
            storeNotice(entry.session.sessionManager, notice);
            entry.run?.history?.notices.push(notice);
          }
        },
      );
  const session = await openPiSession({
    hooks,
    auditSessionId: id,
    turnId: () => live.get(id)?.run?.id,
    meter: goalMeter(id, meta.parent_id),
    preferLocalCompaction: () => live.get(id)?.run?.summaryFailed === true,
    compactionSelection: () => {
      const { provider } = readySelection(row(id)).selection;
      const model = compactionModel(provider.id);
      return model && provider.models.includes(model)
        ? { provider, model, effort: null }
        : undefined;
    },
    cwd: plan.cwd,
    file: existsSync(meta.file) ? meta.file : undefined,
    selection,
    ...options,
    requestView,
    questionPolicy: delegates ? questionPolicy : undefined,
    reminderFramework: delegates ? 'main' : 'subagent',
    goalPrompt: (messages) => {
      const current = live.get(id);
      const goal = current?.goal;
      if (current?.run) current.run.goalAtRequest = goal;
      return goal?.status === 'active' ? goalRequestContext(messages, goal) : undefined;
    },
    goalBudget: () => {
      const current = live.get(id);
      if (!current?.goal || current.goal.status !== 'active') return;
      return goalBudgetNotice({ ...current.goal, budget: tickGoal(current) });
    },
    systemReminders: () => ({
      readOnly: readsOnly(),
      workspace: remote ? 'remote' : meta.project_id ? 'project' : 'chat',
      backgroundTasks: runningTasks(id).map(({ id, kind, label }) => ({ id, kind, label })),
    }),

    customTools: subagentTools(agent, [
      ...options.customTools,
      ...extraTools(permissions?.mode ?? plan.mode),
    ]),
    ...(permissions && {
      permissions: {
        ...permissions,
        beforeRequest: review.beforeRequest,
        stableTools: subagentTools(agent, [...permissions.stableTools, ...extraTools('full')]),
        loadTools: async (mode) =>
          subagentTools(agent, [...(await permissions.loadTools(mode)), ...extraTools(mode)]),
      },
    }),
    ...(meta.parent_id ? { parentSession: row(meta.parent_id).file } : {}),
    retryAfterLimit: () => sessionPreferences(meta.project_id).retryAfterLimit,
    steeringContext: () => {
      const run = live.get(id)?.run;
      return {
        delivered: run?.streamedReply,
        scheduled: run?.scheduled,
        receivedTask: run?.receivedTask,
        goal: run?.goalAtRequest?.status === 'active',
      };
    },
    onRunaway: (toolName) => {
      const run = live.get(id)?.run;
      if (run) run.runaway = toolName;
    },
    beforeTool: async (call) => {
      if (live.get(id)?.run?.readOnly) {
        const blocked = reviewToolBlock(call.toolName);
        if (blocked) return blocked;
      }
      if (chatOwner && foreignChatPath(JSON.stringify(call.input), chatOwner))
        return 'This path belongs to another chat session. Use the directories listed for this chat.';
      await live.get(id)?.run?.captured;
      if ([MCP_INVOKE_TOOL, TOOL_SEARCH_TOOL, 'run_code'].includes(call.toolName)) return;
      const actor = (chatOwner || projectOwner) && chatActor(id);
      if (actor && chatOwner) await chatFiles.beginChatTool(chatOwner, actor, call);
      if (actor && projectOwner)
        await projectHistory.beginProjectTool(projectOwner, cwd, actor, call);
      return undefined;
    },
    ...(chatOwner && {
      afterTool: (toolCallId) => chatFiles.endChatTool(id, toolCallId),
    }),
    ...(projectOwner && {
      afterTool: (toolCallId) => projectHistory.endProjectTool(id, toolCallId),
    }),
  });
  if (signal.aborted) {
    session.dispose();
    signal.throwIfAborted();
  }
  if (row(id).archived) {
    session.dispose();
    throw new Error(i18nT('core.please_restore_the_archived'));
  }
  recordInterruptedCalls(id, repairDanglingToolResults(session.sessionManager));
  if (session.sessionFile && session.sessionFile !== meta.file)
    storeSessionFile(id, session.sessionFile);
  const entry: Live = {
    hooks,
    requestView,
    goal: restoredGoal(session.sessionManager),
    session,
    cwd,
    providerId: selection.provider.id,
    unsubscribe: () => {},
  };
  const finishTurn = session.agent.finishTurn;
  session.agent.finishTurn = async (context, signal) => {
    const notices = entry.run ? undeliveredNotices(entry.run) : [];
    for (const notice of notices)
      await session.sendCustomMessage(noticeMessage(notice), { triggerTurn: false });
    const decision = (await finishTurn?.(context, signal)) ?? undefined;
    if (entry.run?.completedGoal && exhausted(entry.goal?.budget)) entry.run.goalLimited = true;
    if (entry.run?.goalLimited || limitGoal(entry)) return { action: 'end' };
    if (decision?.action === 'end') return decision;
    if (notices.length) return { action: 'continue' };
    const goal = entry.goal;
    if (
      goal?.status !== 'active' ||
      !entry.run ||
      entry.run.cancelled ||
      signal?.aborted ||
      decision ||
      context.toolResults.length ||
      context.message.stopReason !== 'stop' ||
      session.agent.peekQueuedMessages().length
    )
      return decision;
    if (goal.rounds >= goal.maxRounds) {
      saveGoal(entry, {
        ...goal,
        status: 'blocked',
        reason: i18nT('core.the_automatic_execution_limit'),
      });
      return;
    }
    const branch = session.sessionManager.getBranch();
    const repeats = entry.goalTasks?.size ? 0 : repeatedGoalReplies(branch, goal);
    if (repeats >= REPEATED_REPLY_LIMIT) {
      saveGoal(entry, {
        ...goal,
        status: 'blocked',
        reason: i18nT('core.continuous') + repeats + i18nT('core.the_cycle_returns_the'),
      });
      return;
    }
    const handoff = goalHandoff(
      branch,
      goal,
      entry.goalTasks,
      session.model?.contextWindow ?? 0,
      repeats,
    );
    saveGoal(entry, { ...goal, rounds: goal.rounds + 1 });
    await session.sendCustomMessage(goalRoundMessage(entry.run.id, handoff), {
      deliverAs: 'followUp',
    });
    publish(id);
  };
  entry.unsubscribe = session.subscribe((event) => onSessionEvent(id, entry, event));
  live.set(id, entry);
  interruptRunningTurns(id);
  await deliverPendingTaskNotices(id, entry);
  signal.throwIfAborted();
  if (remote)
    void cleanupRecoveredRemoteTasks(id).catch((error: unknown) =>
      console.error(i18nT('core.failed_to_cancel_disconnected'), error),
    );
  return entry;
}

export function disposeLive(id: string, entry: Live): void {
  cancelQuestion(entry);
  void disposeSessionTasks(id).catch((error: unknown) =>
    console.error(i18nT('core.failed_to_recycle_session'), error),
  );
  const closing = entry.hooks?.end();
  if (entry.hooks && closing) {
    const done = closing
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        endingHooks.delete(id);
      });
    endingHooks.set(id, { hooks: entry.hooks, done });
  }
  entry.unsubscribe();
  live.delete(id);
  liveProjection.delete(id);
  publishedMessages.delete(id);
  publishedRevisions.delete(id);
  entry.requestView?.stopPrecompute?.();
  entry.session.dispose();
  forgetSession(id);
}

export function shutdownSessions(timeoutMs: number): Promise<void> {
  if (closingSessions) return closingSessions;
  closingSessions = drainSessions(timeoutMs).finally(() => {
    closingSessions = undefined;
  });
  return closingSessions;
}

async function drainSessions(timeoutMs: number) {
  const openings = [...openingSessions.values()];
  for (const { cancel } of openings) cancel.abort();
  const entries = [...live];
  for (const [, entry] of entries) {
    cancelQuestion(entry);
    if (entry.hooks?.admitting) entry.hooks.cancel();
    if (!entry.run && !entry.session.isCompacting) continue;
    if (entry.run) {
      entry.run.cancelled = true;
      entry.hooks?.cancel();
    }
    if (entry.session.isCompacting) entry.session.abortCompaction();
    void entry.session.abort();
  }
  const settled = Promise.allSettled([
    stopAllTasks(),
    ...Array.from(endingHooks.values(), ({ done }) => done),
    ...entries.map(async ([, entry]) => {
      await entry.hooks?.admitting;
      await entry.run?.done;
      await entry.hooks?.end('shutdown');
    }),
    ...openings.map(({ opening, cancel }) =>
      opening.catch((error: unknown) => {
        if (error !== cancel.signal.reason) throw error;
      }),
    ),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  const results = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  if (!results) {
    for (const [, entry] of entries) entry.hooks?.abortShutdown();
    for (const { hooks } of endingHooks.values()) hooks.abortShutdown();
  }
  for (const result of results ?? [])
    if (result.status === 'rejected')
      console.error(i18nT('core.closure_failed_to_complete'), result.reason);
  for (const [id, entry] of entries) if (live.get(id) === entry) disposeLive(id, entry);
}

export function hasLiveSessions(): boolean {
  return live.size > 0 || openingSessions.size > 0 || endingHooks.size > 0;
}

export function invalidateSessions(providerId?: string) {
  for (const [id, entry] of live) {
    if (providerId && entry.providerId !== providerId) continue;
    if (!entry.run && !entry.session.isCompacting) disposeLive(id, entry);
    else {
      entry.stale = true;
    }
  }
}

const SUBAGENT_READ_ONLY = 'nisyro-subagent-read-only';

export async function runSubagent(
  id: string,
  prompt: string,
  signal: AbortSignal | undefined,
  onEvent: (event: AgentSessionEvent) => void,
  options?: Parameters<RunSubagent>[4],
): Promise<SubagentResult> {
  if (options?.changedModel) await applySelection(id);
  const entry = await ensureLive(id);
  if (entry.run || entry.session.isCompacting) throw new Error(i18nT('core.this_sub_agent_is'));
  if (signal?.aborted) return { status: 'stopped', reply: null };
  const owner = entry.hooks?.parentId ? live.get(entry.hooks.parentId)?.hooks : undefined;
  owner?.childStarted(id);
  const inbox = options?.inbox;
  let turnId = randomUUID();
  let last: AgentMessage | undefined;
  const unsubscribe = entry.session.subscribe((event) => {
    if (event.type === 'message_end' && event.message.role === 'assistant') last = event.message;
    if (inbox && event.type === 'message_start' && event.message.role === 'user') {
      const { meta } = splitMeta(textOf(event.message.content));
      for (const sourceId of meta.inputIds ?? (meta.inputId ? [meta.inputId] : []))
        inbox.pending.delete(sourceId);
    }
    onEvent(event);
  });
  const stop = () => cancelRun(id);
  signal?.addEventListener('abort', stop, { once: true });
  const previousReadOnly = entry.readOnly;
  try {
    const manager = entry.session.sessionManager;
    const locked = manager
      .getBranch()
      .some((record) => record.type === 'custom' && record.customType === SUBAGENT_READ_ONLY);
    if (options?.restrictToReads && !locked) manager.appendCustomEntry(SUBAGENT_READ_ONLY, true);
    entry.readOnly = locked || options?.readOnly === true || options?.restrictToReads === true;
    const instruction = entry.readOnly
      ? 'This delegation is read-only. Inspect and report findings without changing files or external state.\n\n'
      : '';
    let status: TurnStatus;
    for (;;) {
      const pending = [...(inbox?.pending ?? [])];
      const body = [prompt, ...pending.map(([, message]) => message)].filter(Boolean).join('\n\n');
      if (inbox)
        inbox.steer = async (sourceId, message) => {
          if (entry.run?.finishing || inbox.steering) return;
          inbox.steering = true;
          try {
            const extra = await entry.hooks?.submit(message, 'steer', sourceId);
            if (entry.run?.finishing || entry.run?.cancelled) {
              inbox.steering = false;
              return;
            }
            await entry.session.steer(
              `${encodeMeta({ turnId, body: message, inputId: sourceId })}${message}${extra ?? ''}`,
            );
          } catch (error) {
            inbox.steering = false;
            throw error;
          }
        };
      try {
        status = await runTurn(id, entry, turnId, [], async () => {
          const result = await entry.hooks?.submit(body, 'subagent');
          if (entry.run?.cancelled) return;
          await entry.session.prompt(
            `${encodeMeta({ turnId, body, inputIds: pending.map(([sourceId]) => sourceId) })}${instruction}${body}${result ?? ''}`,
          );
        });
      } finally {
        if (inbox) inbox.steering = false;
      }
      if (status !== 'completed' || !inbox?.pending.size || signal?.aborted) break;
      prompt = '';
      turnId = randomUUID();
    }
    if (last?.role !== 'assistant') return { status, reply: null };
    const reply = last.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n\n')
      .trim();
    const failure = turnFailures(entry.session.sessionManager).findLast(
      (item) => item.turnId === turnId,
    )?.reason;
    return {
      status,
      reply: reply || null,
      ...(status === 'failed'
        ? {
            error:
              last.stopReason === 'error'
                ? modelError(last)
                : (failure ?? i18nT('core.unknown_error')),
          }
        : {}),
    };
  } finally {
    entry.readOnly = previousReadOnly;
    signal?.removeEventListener('abort', stop);
    owner?.childFinished(id);
    unsubscribe();
  }
}

export function cancelRun(id: string, source: 'user' | 'hook' = 'user'): ChatQueuedDraft | null {
  const entry = live.get(id);
  cancelQuestion(entry);
  const draft = withdrawQueued(id);
  entry?.hooks?.cancel();
  if (entry?.run) {
    entry.run.cancelled = source === 'user' ? 'user' : true;
    const { stopCommands, stopSubagents } = sessionPreferences(row(id).project_id);
    const matches = (kind: 'bash' | 'subagent') => (kind === 'bash' ? stopCommands : stopSubagents);
    if (stopCommands || stopSubagents) stopSessionTasks(id, matches);
    if (stopSubagents)
      for (const childId of childSessionIds(id)) stopSessionTasks(childId, matches);
  }
  void entry?.session.abort();
  return draft;
}

export async function resumeRun(id: string, resumeId: string): Promise<WorkspaceChat> {
  if (row(id).parent_id) throw new Error(i18nT('core.the_child_agent_s'));
  const entry = await ensureLive(id);
  if (entry.run || entry.hooks?.admitting || entry.session.isCompacting || entry.extraCompacting)
    throw new Error(i18nT('core.please_wait_for_the_2'));
  const { turnId, readOnly, goal, start } = prepareResume(entry.session, resumeId);
  const previousReadOnly = entry.readOnly;
  entry.readOnly = readOnly;
  try {
    if (goal) {
      changeGoal(entry, 'resume', listStoredTasks(id));
      return await resumeGoal(id, entry);
    }
    await runTurn(id, entry, turnId, [], start);
    return snapshot(id);
  } catch (error) {
    if (goal && entry.goal?.status === 'active') {
      changeGoal(entry, 'pause');
      publish(id);
    }
    throw error;
  } finally {
    entry.readOnly = previousReadOnly;
  }
}

export function stopArchivedRun(id: string): void {
  const entry = live.get(id);
  if (!entry) return;
  cancelQuestion(entry);
  if (entry.run) {
    entry.run.cancelled = true;
    entry.hooks?.cancel();
  }
  entry.session.abortCompaction();
  void entry.session.abort();
  if (!entry.run) void entry.hooks?.end('archive')?.catch((error: unknown) => console.error(error));
}

const goalRoundMessage = (turnId: string, content: string) => ({
  customType: GOAL_ROUND,
  content,
  display: false,
  details: { turnId },
});

export async function resumeGoal(id: string, entry: Live): Promise<WorkspaceChat> {
  const last = entry.session.messages.findLast((message) => message.role === 'assistant');
  if (waitingQuestion(last, entry.session.messages)) return snapshot(id);
  const turnId = unfinishedTurn(entry) ?? randomUUID();
  const prompt = goalRecovery(
    entry.session.sessionManager.getBranch(),
    entry.goal!,
    entry.goalTasks,
    entry.session.model?.contextWindow ?? 0,
  );
  await runTurn(id, entry, turnId, [], () =>
    entry.session.sendCustomMessage(goalRoundMessage(turnId, prompt), { triggerTurn: true }),
  );
  return snapshot(id);
}

function unfinishedTurn(entry: Live): string | undefined {
  const last = projectMessages(entry.session.messages).findLast(
    (message) => !message.extension && !message.compacted,
  );
  if (!last) return undefined;
  if (last.task) return last.task.turnId;
  if (isFinalReply(last)) return;
  if (last.role === 'assistant' && !last.interrupted && !last.stopped) {
    const reply = entry.session.messages.findLast((message) => message.role === 'assistant');
    if (emptyReplyDisposition(reply) === 'final') return;
  }
  return last.turnId;
}

function deliverTaskNotice(id: string, notice: TaskNotice, wake: boolean): Promise<void> {
  return noticeDelivery.deliver(id, notice, wake, async (item, dispatch) => {
    while (dispatch.current() && !closingSessions) {
      if (row(id).archived) return;
      const entry = await ensureLive(id);
      if (closingSessions || !dispatch.current() || row(id).archived) return;
      const run = entry.run;
      const shouldWake =
        dispatch.shouldWake() &&
        !(
          entry.goal?.status === 'blocked' &&
          exhausted(entry.goal.budget) &&
          entry.goalTasks?.has(item.details.taskId)
        );
      if (!shouldWake) {
        await entry.session.sendCustomMessage(noticeMessage(item), { triggerTurn: false });
        return;
      }
      if (run && !run.finishing && !run.cancelled && entry.session.isStreaming) {
        enqueueNotice(run.notices, item);
        return;
      }
      if (run || entry.session.isCompacting) {
        await (run ? run.done : entry.session.waitForIdle());
        continue;
      }
      const turnId = unfinishedTurn(entry) ?? randomUUID();
      const message = noticeMessage({ ...item, details: { ...item.details, turnId } });
      await runTurn(
        id,
        entry,
        turnId,
        [],
        () => entry.session.sendCustomMessage(message, { triggerTurn: true }),
        'background',
      );
      return;
    }
  });
}
async function deliverPendingTaskNotices(id: string, entry: Live) {
  for (const notice of unrecordedTaskNotices(id, entry)) {
    try {
      await deliverTaskNotice(id, notice, false);
    } catch (error) {
      console.error(i18nT('core.failed_to_resume_background'), error);
    }
  }
}

export async function askSession(
  id: string,
  input: ChatAskInput & { instructions?: string; readOnly?: boolean },
  inputId?: string,
  delivery?: { signal: AbortSignal; onDelivered: () => void; mode?: PermissionMode },
): Promise<WorkspaceChat> {
  delivery?.signal.throwIfAborted();
  if (row(id).parent_id) throw new Error(i18nT('core.the_child_agent_s'));
  const entry = await ensureLive(id);
  delivery?.signal.throwIfAborted();
  if (entry.hooks?.admitting) {
    await entry.hooks.admitting;
    return askSession(id, input, inputId, delivery);
  }
  if (delivery && (entry.run || entry.session.isCompacting)) {
    await (entry.run?.done ?? entry.session.waitForIdle());
    return askSession(id, input, inputId, delivery);
  }
  if (entry.extraCompacting) throw new Error(i18nT('core.compressing_context_please_wait'));
  const current = entry.run;
  if (current && !input.replaceLastUser) {
    if (!current.finishing && !current.cancelled)
      return steerRun(id, entry, current, input, inputId);
    await current.done;
    return askSession(id, input, inputId);
  }
  if (entry.run) throw new Error(i18nT('core.please_wait_for_the'));
  if (entry.session.isCompacting) throw new Error(i18nT('core.compressing_context_please_wait'));
  const meta = row(id);
  if (meta.archived) throw new Error(i18nT('core.please_restore_the_archived'));
  const pending = preparePrompt(
    input,
    meta,
    input.replaceLastUser ? undefined : unfinishedTurn(entry),
    inputId,
    delivery?.mode,
  );
  const { userText, turnId } = pending;
  const admission = entry.hooks?.reserveTurn();
  try {
    let context = '';
    if (entry.hooks) {
      const resumed = entry.session.messages.some((message) => message.role === 'user');
      await entry.hooks.begin(
        turnId,
        resumed,
        resumed && !!entry.session.sessionManager.getHeader()?.parentSession,
        delivery?.signal,
      );
      context = await entry.hooks.submit(
        userText,
        delivery ? 'schedule' : 'direct',
        inputId,
        delivery?.signal,
      );
      delivery?.signal.throwIfAborted();
      if (entry.run || live.get(id) !== entry) throw new Error(i18nT('core.please_wait_for_the'));
    }
    delivery?.signal.throwIfAborted();
    entry.hooks?.signal.throwIfAborted();
    const { prompt, images, attachments, comments } = pending.publish(row(id));
    cancelQuestion(entry);
    if (input.replaceLastUser) {
      const branch = entry.session.sessionManager.getBranch();
      const lastUser = [...branch]
        .reverse()
        .find((item) => item.type === 'message' && item.message.role === 'user');
      if (!lastUser) throw new Error(i18nT('core.no_message_to_edit'));
      if (meta.project_id === null) {
        const replaced = branch.slice(branch.indexOf(lastUser)).flatMap((item) => {
          const replacedTurn = entryTurnId(item);
          return replacedTurn ? [replacedTurn] : [];
        });
        await chatFiles.revertChatTurns(id, [...new Set(replaced)]);
        if (entry.run) throw new Error(i18nT('core.please_wait_for_the'));
      }
      if (lastUser.parentId) entry.session.sessionManager.branch(lastUser.parentId);
      else entry.session.sessionManager.resetLeaf();
      entry.session.agent.state.messages =
        entry.session.sessionManager.buildSessionContext().messages;
      entry.goal = restoredGoal(entry.session.sessionManager);
      delete entry.goalTasks;
    }
    delivery?.signal.throwIfAborted();
    entry.hooks?.signal.throwIfAborted();
    const budgetedGoal =
      entry.goal?.status === 'active' &&
      (entry.goal.budget?.verify || Object.keys(entry.goal.budget?.limits ?? {}).length > 0);
    if (
      !input.replaceLastUser &&
      meta.title_temporary &&
      !entry.session.messages.some((message) => message.role === 'user')
    ) {
      const generateTitle =
        Boolean(userText) && sessionPreferences(meta.project_id).generateTitle && !budgetedGoal;
      storeTitle(
        id,
        chatInputLabel(userText, input.tokens) ||
          comments[0]?.comment ||
          comments[0]?.quote ||
          attachments[0]?.name ||
          i18nT('core.image_request'),

        generateTitle,
      );
      if (generateTitle) generateSessionTitles(id, chatInputLabel(userText, input.tokens));
    }
    const restoreMode = delivery?.mode ? readPermissionMode(id) : null;
    if (delivery?.mode) writePermissionMode(id, delivery.mode);
    const previousReadOnly = entry.readOnly;
    if (input.readOnly) entry.readOnly = true;
    let delivered = false;
    const memoryInputs = userText ? [userText] : [];
    const status = await runTurn(
      id,
      entry,
      turnId,
      input.attachments,
      async () => {
        delivery?.signal.throwIfAborted();
        let receiptError: unknown;
        const unsubscribe = entry.session.subscribe((event) => {
          if (event.type === 'message_end' && event.message.role === 'user') {
            if (!delivery) {
              const { meta, text } = splitMeta(textOf(event.message.content));
              if (
                meta.turnId === turnId &&
                meta.inputId &&
                meta.inputId !== inputId &&
                text &&
                entry.run?.steers.some((steer) => steer.inputId === meta.inputId)
              )
                memoryInputs.push(text);
              return;
            }
            unsubscribe?.();
            queueMicrotask(() => {
              const leaf = entry.session.sessionManager.getLeafEntry();
              if (leaf?.type !== 'message' || leaf.message !== event.message) return;
              try {
                delivery.onDelivered();
                delivered = true;
              } catch (error) {
                receiptError = error;
              }
            });
          }
        });
        try {
          if (entry.run?.cancelled) return;
          await entry.session.prompt(prompt + context, images.length ? { images } : undefined);
          if (receiptError) throw receiptError;
        } finally {
          unsubscribe();
        }
      },
      delivery && input.scheduled
        ? { title: input.scheduled.title, delivered: () => delivered }
        : 'direct',
    ).finally(() => {
      if (input.readOnly) entry.readOnly = previousReadOnly;
      if (delivery) cancelQuestion(entry);
      if (restoreMode) writePermissionMode(id, restoreMode);
    });
    if (
      status === 'completed' &&
      !delivery &&
      !budgetedGoal &&
      memoryInputs.length &&
      !entry.session.isStreaming &&
      entry.session.messages.at(-1)?.role === 'assistant'
    ) {
      void updateMemory(memoryInputs).catch(() =>
        console.error(i18nT('core.failed_to_organize_memory')),
      );
    }
    return snapshot(id);
  } finally {
    if (entry.hooks && admission && entry.hooks.admitting === admission) {
      try {
        await entry.hooks.rollbackTurn();
      } finally {
        entry.hooks.releaseTurn();
      }
    }
  }
}

async function updateMemory(messages: readonly string[]) {
  const prefs = personalization();
  if (!prefs.useMemory || !prefs.autoMemory) return;
  const choice = prefs.memoryModel;
  const provider =
    choice &&
    usableLlmProviders().find(
      (item) => item.id === choice.providerId && item.models.includes(choice.model),
    );
  const fallback = !choice && defaultModelChoice();
  const selection =
    choice && provider
      ? { provider, model: choice.model, effort: null }
      : fallback && fallback.kind === 'ready'
        ? fallback.selection
        : null;
  if (!selection) return;
  const summary = await summarizePreferences(selection, prefs.summary, messages);
  if (summary === undefined || summary === prefs.summary) return;
  const current = personalization();
  if (current.useMemory && current.autoMemory && current.summary === prefs.summary)
    savePersonalization({ summary });
}

async function runTurn(
  id: string,
  entry: Live,
  turnId: string,
  attachments: string[],
  start: () => Promise<void>,
  source: 'direct' | 'background' | { title: string; delivered(): boolean } = 'direct',
): Promise<TurnStatus> {
  const meta = row(id);
  if (meta.archived) throw new Error(i18nT('core.please_restore_the_archived'));
  const child = meta.parent_id !== null;
  const model = entry.session.model;
  const { autoCompact, keepRecentTokens, retries, retryDelay } = sessionPreferences(
    meta.project_id,
  );
  const autoCompaction =
    autoCompact && model ? modelAutoCompaction(entry.providerId, model.id) : undefined;
  const profile = model
    ? resolveCompactionProfile({ ...model, autoCompactAt: autoCompaction, keepRecentTokens })
    : undefined;
  const window = profile?.automaticTriggerAt ?? Infinity;
  if (!autoCompact) entry.requestView?.stopPrecompute?.();
  if (entry.requestView) entry.requestView.autoCompactAt = autoCompaction;
  entry.session.settingsManager.applyOverrides({
    retry: { enabled: retries > 0, maxRetries: retries, baseDelayMs: retryDelay * 1000 },
    compaction: {
      enabled: autoCompact,
      keepRecentTokens: profile?.keepRecentTokens ?? keepRecentTokens,
      ...(model && { reserveTokens: model.contextWindow - window }),
    },
  });
  let finishRun!: () => void;
  const run: Run = {
    streamedAt: 0,
    scheduled: typeof source === 'object',
    id: turnId,
    readOnly: entry.readOnly === true,
    cancelled: false,
    steers: [],
    notices: [],
    done: new Promise<void>((resolve) => {
      finishRun = resolve;
    }),
  };
  cancelQuestion(entry);
  entry.run = run;
  entry.hooks?.releaseTurn();
  beginGoalTime(entry);
  beginTurn(id, turnId);
  liveSteps.set(id, new Map());
  liveThinking.set(id, new Map());
  runEvent(id, 'running');
  let status: TurnStatus = 'completed';
  let awaitingAnswer = false;
  let autoAnswer: string | undefined;
  let failure: string | undefined;
  let stopNotice: string | undefined;
  const startedAt = new Date().toISOString();

  const scoped = !fullAccess(meta);
  const chat = meta.project_id === null;
  const compaction = sessionCompaction(entry, {
    enabled: autoCompact,
    threshold: window,
    customTrigger: autoCompaction !== undefined,
    pending: () => awaitingAnswer || run.steers.length > 0 || steeringPending(run),
    error: (error) => console.error(i18nT('core.session_automatic_compression_failed'), error),
  });
  const report = observeTurn(entry.session, {
    sessionId: id,
    turnId,
    source: child ? 'subagent' : typeof source === 'object' ? 'scheduled' : source,
    readOnly: run.readOnly === true,
    ...(model && {
      model: {
        provider: entry.providerId || model.provider || 'unknown',
        api: model.api || 'unknown',
        id: model.id,
        contextWindow: model.contextWindow ?? 0,
      },
    }),
  });
  const remote = isRemoteSession(meta);
  const capture = new TurnCapture<changes.DirectorySnapshot>({
    sessionId: id,
    turnId,
    mode: remote ? 'remote' : child ? 'child' : chat ? 'chat' : 'project',
    remoteReason: i18nT('core.remote_sessions_do_not'),
    startChat: () => chatFiles.startChatTurn(id, turnId),
    baseline: () => changes.captureTurnDirectory(id, turnId, entry.cwd, scoped),
    save: (before) => changes.saveTurnBaseline(id, turnId, before),
    onSaveError: (error) => console.error(i18nT('core.failed_to_record_pre_2'), error),
  });
  let primaryFailure = false;
  try {
    run.captured = capture.start();
    await entry.hooks?.begin(
      turnId,
      entry.session.messages.some((message) => message.role === 'user'),
    );
    await compaction.evaluate('admission');
    if (entry.hooks?.halted) run.cancelled = true;
    if (run.cancelled) status = 'stopped';
    else await start();
    ({ status, failure, stopNotice, awaitingAnswer, autoAnswer } = await settleResponse(
      entry,
      run,
      child,
    ));
  } catch (error) {
    primaryFailure = true;
    status = run.cancelled ? 'stopped' : 'failed';
    failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    report.finalizing();
    const hookHalted = Boolean(entry.hooks?.halted);
    const settlement = new TurnSettlement({
      sessionId: id,
      turnId,
      current: () => entry.run === run,
      release() {
        entry.run = undefined;
        liveSteps.delete(id);
        liveProjection.delete(id);
        liveThinking.delete(id);
      },
      finish: finishRun,
      report: () =>
        report({
          status: status === 'completed' && awaitingAnswer ? 'waiting_input' : status,
          cancelled: run.cancelled,
          goalLimited: run.goalLimited,
          runaway: run.runaway,
          hookHalted,
          failure,
          compaction: compaction.snapshot(),
        }),
    });
    try {
      run.finishing = true;
      await settlement.perform('steering', () => finishSteering(run));
      if (status !== 'completed' && entry.hooks) {
        await entry.hooks
          .emit(status === 'stopped' ? 'TurnCancelled' : 'TurnFailed', {
            status,
            error: entry.hooks.halted ?? failure,
          })
          .catch((error: unknown) => console.error(error));
      }
      settlement.record('inputs', () => reconcilePendingInputs(id));
      settlement.record('turn', () =>
        settleTurn(
          id,
          turnId,
          status === 'completed' && awaitingAnswer ? 'waiting_input' : status,
          failure,
        ),
      );
      settlement.record('clock', () => {
        stopGoalClock(entry);
        limitGoal(entry);
      });
      const activeGoal = entry.goal?.status === 'active' ? entry.goal : undefined;
      if (activeGoal && (!awaitingAnswer || run.cancelled))
        settlement.record('goal', () => saveGoal(entry, { ...activeGoal, status: 'paused' }));
      const changesError = await capture.settle({
        chat,
        remote,
        child: Boolean(child),
        endChat: () => chatFiles.endChatTools(id),
        endProject: () => projectHistory.endProjectTools(id),
        freezeChat: (problem) =>
          chatFiles.freezeChatTurn(meta.parent_id ?? id, id, turnId, startedAt, status, problem),
        freezeProject: (before, problem) =>
          changes.freezeTurnChanges(
            id,
            turnId,
            entry.cwd,
            startedAt,
            status,
            before,
            problem,
            scoped,
          ),
      });
      const orphaned = takeSteers(entry, run);
      const archived = Boolean(row(id).archived);
      if (archived) for (const { inputId } of orphaned) removePendingInput(id, inputId);
      const lostNotices = undeliveredNotices(run);
      try {
        settlement.record('attachments', () =>
          releaseChatAttachments([
            ...attachments,
            ...run.steers.flatMap((steer) => steer.input.attachments),
            ...(archived ? orphaned.flatMap((steer) => steer.input.attachments) : []),
          ]),
        );
        const finishedThinking = [...(liveThinking.get(id) ?? [])].filter(
          ([, time]) => time.finishedAt !== undefined,
        );
        if (finishedThinking.length)
          settlement.record('thinking', () =>
            entry.session.sessionManager.appendCustomEntry(
              THINKING_TIME,
              Object.fromEntries(finishedThinking),
            ),
          );
        if (status === 'stopped' && run.cancelled === 'user' && !child && source === 'direct')
          settlement.record('stopped', () =>
            recordStoppedRun(entry.session.sessionManager, turnId, {
              readOnly: run.readOnly,
              goal: Boolean(activeGoal),
            }),
          );
        if (stopNotice)
          settlement.record('notice', () =>
            entry.session.sessionManager.appendCustomEntry(TURN_FAILURE, {
              turnId,
              reason: stopNotice,
              ...(run.lastAssistant?.role === 'assistant' && {
                at: run.lastAssistant.timestamp + (run.lastAssistant.durationMs ?? 0),
              }),
            }),
          );
        if (status === 'completed' && !archived)
          await settlement.perform('compaction', () => compaction.evaluate('settlement'));
        settlement.record('hooks', () => entry.hooks?.finish());
        if (archived) await settlement.perform('close', () => entry.hooks?.end('archive'));
        settlement.release();
        const sessionFile = entry.session.sessionFile;
        if (sessionFile) settlement.record('session_file', () => storeSessionFile(id, sessionFile));
        settlement.record('activity', () => touch(id, entry));
        settlement.record('event', () =>
          runEvent(id, awaitingAnswer ? 'waiting_input' : status, undefined, turnId, changesError),
        );
        settlement.record('publish', () => publish(id));
        if (awaitingAnswer) {
          settlement.record('notification', () => hostPorts().notifier.notifyAwaitingAnswer(id));
          if (!archived && !run.cancelled && autoAnswer) {
            const goal = entry.goal;
            const content = autoAnswer;
            settlement.record('question', () =>
              scheduleQuestion(
                entry,
                { turnId, content },
                {
                  eligible: () =>
                    live.get(id) === entry &&
                    !entry.run &&
                    !entry.stale &&
                    !row(id).archived &&
                    entry.goal?.objective === goal?.objective &&
                    entry.goal?.status === 'active' &&
                    sessionPreferences(meta.project_id).goalQuestionPolicy === 'skip',
                  busy: () => entry.session.isCompacting || !!entry.extraCompacting,
                  deliver: ({ turnId, content }) =>
                    runTurn(id, entry, turnId, [], () =>
                      entry.session.sendCustomMessage(
                        {
                          customType: 'nisyro-question-timeout',
                          display: false,
                          content,
                          details: { turnId },
                        },
                        { triggerTurn: true },
                      ),
                    ),
                  failed: (error) => console.error(i18nT('core.continue_to_fail_after'), error),
                },
              ),
            );
          }
        } else if (status !== 'stopped' && !child) {
          const terminal = status;
          settlement.record('notification', () => {
            const notifier = hostPorts().notifier;
            if (typeof source === 'object') {
              if (source.delivered())
                notifier.notifyRunFinished(id, terminal, 'schedule', source.title);
            } else if (status === 'completed' && run.completedGoal) {
              notifier.notifyRunFinished(id, terminal, 'goal', run.completedGoal);
            } else if (
              status === 'completed' &&
              (source === 'background' || run.receivedTask) &&
              !runningTasks(id).length &&
              !lostNotices.length
            ) {
              notifier.notifyRunFinished(id, terminal, 'background');
            } else if (
              status === 'failed' ||
              source === 'direct' ||
              sessionPreferences(meta.project_id).notifyProgress
            ) {
              notifier.notifyRunFinished(id, terminal);
            }
          });
        }
        settlement.record('checkpoint', () =>
          checkpointSession(id, entry.session.sessionFile ?? ''),
        );
        if (entry.stale) settlement.record('dispose', () => disposeLive(id, entry));
      } finally {
        if (!settlement.did('hooks')) settlement.record('hooks', () => entry.hooks?.finish());
        settlement.release();
      }
      if (!archived) {
        if (!run.cancelled || run.cancelled === 'goal')
          for (const steer of orphaned)
            void askSession(id, steer.input, steer.inputId).catch((error: unknown) =>
              console.error(i18nT('core.failed_to_send_queue'), error),
            );
        for (const notice of lostNotices)
          void deliverTaskNotice(id, notice, !run.cancelled).catch((error: unknown) =>
            console.error(i18nT('core.background_task_notification_delivery'), error),
          );
      }
    } catch (error) {
      settlement.interrupt(error);
    } finally {
      if (!settlement.did('hooks')) settlement.record('hooks', () => entry.hooks?.finish());
      settlement.finish(primaryFailure);
    }
  }
  return status;
}
