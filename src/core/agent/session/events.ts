import { isSummaryFailure } from '../context/compaction';
import { recordToolProgress } from './tool-progress';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { agentContract, type RunStatus, type TaskNoticeDetails } from '../../protocol/agent';
import { emit } from '../../ports';
import { live, liveProjection, liveSteps, liveThinking, type Live } from './live';
import {
  projectMessages,
  publish,
  queuedTexts,
  thinkingKey,
  usageOf,
  COMPACTION_DETAILS,
  TASK_NOTICE,
} from './projection';
import { storeActivity, sessionUserMessageCount } from './store';
import { streamReply } from './stream';
import { receiveTaskNotice } from './task-notices';

export function onSessionEvent(id: string, entry: Live, event: AgentSessionEvent) {
  if ('parentToolCallId' in event && event.parentToolCallId) return;
  switch (event.type) {
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end': {
      const steps = liveSteps.get(id);
      if (!steps) return;
      recordToolProgress(steps, entry.run, event);
      if (event.type === 'tool_execution_update') stream(id, entry);
      else {
        runEvent(id, 'running', entry.run?.tool);
        publish(id);
      }
      break;
    }
    case 'message_update': {
      const update = event.assistantMessageEvent;
      if (
        (update.type === 'text_delta' ||
          update.type === 'thinking_delta' ||
          update.type === 'toolcall_delta') &&
        update.delta.length > 0
      ) {
        const now = performance.now();
        if (entry.outputTiming) entry.outputTiming.lastDeltaAt = now;
        else
          entry.outputTiming = {
            ttftMs: Math.max(0, Date.now() - update.partial.timestamp),
            firstDeltaAt: now,
            lastDeltaAt: now,
          };
      }
      const times = liveThinking.get(id);
      if (times && update.type === 'thinking_start')
        times.set(thinkingKey(update.partial.timestamp, update.contentIndex), {
          startedAt: Date.now(),
        });
      else if (times && update.type === 'thinking_end') {
        const time = times.get(thinkingKey(update.partial.timestamp, update.contentIndex));
        if (time) time.finishedAt = Date.now();
      }
      stream(id, entry, update);
      break;
    }
    case 'compaction_end': {
      if (
        entry.run &&
        event.reason === 'threshold' &&
        !event.aborted &&
        event.errorMessage &&
        isSummaryFailure(event.errorMessage)
      )
        entry.run.summaryFailed = true;
      if (event.result) {
        if (entry.run) delete entry.run.summaryFailed;
        liveProjection.delete(id);
        if (entry.run) {
          delete entry.run.history;
          delete entry.run.usage;
        }
        const { tokensBefore, estimatedTokensAfter } = event.result;
        if (estimatedTokensAfter !== undefined) entry.compactedTokens = estimatedTokensAfter;
        const sessionManager = entry.session.sessionManager;
        const compaction = sessionManager.getBranch().findLast(({ type }) => type === 'compaction');
        if (compaction) {
          sessionManager.appendCustomEntry(COMPACTION_DETAILS, {
            id: compaction.id,
            mode: event.reason === 'manual' && !entry.extraCompacting ? 'manual' : 'auto',
            ...(estimatedTokensAfter !== undefined && {
              releasedTokens: Math.max(0, tokensBefore - estimatedTokensAfter),
            }),
          });
        }
      }
      touch(id, entry);
      publish(id);
      break;
    }
    case 'message_end':
      if (event.message.role === 'user') {
        queueMicrotask(() => {
          touch(id, entry);
          publish(id);
        });
        break;
      }
      if (event.message.role === 'assistant') {
        if (entry.run) {
          entry.run.lastAssistant = event.message;
          delete entry.run.streamedReply;
        }
        const { usage, stopReason } = event.message;
        const { outputTiming } = entry;
        delete entry.outputTiming;
        delete entry.generationMetrics;
        if (outputTiming && stopReason !== 'error' && stopReason !== 'aborted') {
          const generationMs = outputTiming.lastDeltaAt - outputTiming.firstDeltaAt;
          entry.generationMetrics = {
            ttftMs: outputTiming.ttftMs,
            ...(usage.output > 1 &&
              generationMs > 0 && {
                tokensPerSecond: ((usage.output - 1) * 1000) / generationMs,
              }),
          };
        }
      }
      if (event.message.role === 'custom' && event.message.customType === TASK_NOTICE) {
        receiveTaskNotice(id, entry, event.message.details as TaskNoticeDetails);
      }
      touch(id, entry);
      publish(id);
      break;
    case 'compaction_start':
      touch(id, entry);
      publish(id);
      break;
    case 'queue_update':
      emit(agentContract, 'queue', {
        sessionId: id,
        queued: queuedTexts(event.steering),
      });
      break;
    case 'auto_retry_start':
      if (entry.run) entry.run.retry = { attempt: event.attempt, maxAttempts: event.maxAttempts };
      publish(id);
      break;
    case 'auto_retry_end':
      if (entry.run) delete entry.run.retry;
      publish(id);
      break;
  }
}

function stream(
  id: string,
  entry: Live,
  update?: Extract<AgentSessionEvent, { type: 'message_update' }>['assistantMessageEvent'],
) {
  const run = entry.run;
  if (!run) return;
  const frame = streamReply(run, id, run.tool, update, () => {
    const source = entry.session.messages;
    const current = source.slice(
      Math.max(
        0,
        source.findLastIndex((message) => message.role === 'user'),
      ),
    );
    const partial = entry.session.state.streamingMessage;
    if (partial) current.push(partial);
    return projectMessages(current, liveSteps.get(id), true, undefined, liveThinking.get(id)).at(
      -1,
    );
  });
  if (frame) {
    const usage = usageOf(entry);
    const tokens = update && 'partial' in update && update.partial.usage.totalTokens;
    frame.contextUsage =
      usage && tokens
        ? { ...usage, tokens, percent: (100 * tokens) / usage.contextWindow, estimated: false }
        : usage;
    emit(agentContract, 'session-stream', frame);
    if (
      !run.streamedReply &&
      update &&
      'partial' in update &&
      update.partial.content.some((block) =>
        block.type === 'text'
          ? block.text
          : block.type === 'thinking' && !block.redacted && block.thinking,
      )
    )
      run.streamedReply = true;
  }
}

export function touch(id: string, entry: Live) {
  storeActivity(id, sessionUserMessageCount(entry.session.sessionManager));
}

export function runEvent(
  sessionId: string,
  status: RunStatus,
  activeTool?: string,
  finishedRunId?: string,
  changesError?: string,
) {
  const entry = live.get(sessionId);
  emit(agentContract, 'run-event', {
    sessionId,
    runId: finishedRunId ?? entry?.run?.id ?? '',
    status,
    activeTool,
    ...(changesError ? { changesError } : {}),
  });
}
