import { sameModel, type ModelIdentity } from './model-switch';
import { fitEarlierReplies } from './projection/replies';
import { fitHistoryWindow } from './history-window';
import { compactionWindow } from './compaction';
import { isDeepStrictEqual } from 'node:util';
import { prepareRequestHistory, type ProjectionTrace } from './request-history';
import {
  permissionPrefixChanged,
  visibleHistory,
  withCollaborationPrompt,
  type RequestView,
} from './request-prefix';
import { piLoaded, requirePiSync } from '../session/store';
import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import { imageTokens } from './image-tokens';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { extraTokenUnits as extraBytes } from './text-cost';
export function messageTokens(
  message: AgentMessage,
  estimate: (message: AgentMessage) => number,
  base = estimate(message),
) {
  if (!base) return 0;
  let extra = 0;
  let visualAdjustment = 0;
  switch (message.role) {
    case 'user':
    case 'toolResult':
    case 'custom':
      if (typeof message.content === 'string') extra = extraBytes(message.content);
      else
        for (const block of message.content) {
          if (block.type === 'text') extra += extraBytes(block.text);
          else if (block.type === 'image') {
            const tokens = imageTokens(block);
            if (tokens !== undefined) {
              const baseline = estimate({
                role: 'user',
                content: [block],
                timestamp: message.timestamp,
              });
              visualAdjustment += tokens - baseline;
            }
          }
        }
      break;
    case 'assistant':
      for (const block of message.content) {
        if (block.type === 'text') extra += extraBytes(block.text);
        else if (block.type === 'thinking') extra += extraBytes(block.thinking);
        else if (block.type === 'toolCall')
          extra += extraBytes(block.name) + extraBytes(JSON.stringify(block.arguments));
      }
      break;
    case 'system':
      if (typeof message.content === 'string') extra = extraBytes(message.content);
      else for (const block of message.content) extra += extraBytes(block.text);
      if (message.sections)
        for (const section of Object.values(message.sections))
          if (section) extra += extraBytes(section);
      if (message.toolsAdded) extra += extraBytes(JSON.stringify(message.toolsAdded));
      break;
    case 'compactionSummary':
    case 'branchSummary':
      extra = extraBytes(message.summary);
      break;
    case 'bashExecution':
      extra = extraBytes(message.command) + extraBytes(message.output);
      break;
  }
  return Math.max(0, base + Math.ceil(extra / 4) + visualAdjustment);
}

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Estimate = (message: AgentMessage) => number;
type SystemResolver = typeof import('@earendil-works/pi-ai').getCurrentSystemMessage;

function measuredTokens(message: Assistant) {
  const { totalTokens, input, output, cacheRead, cacheWrite } = message.usage;
  const tokens = totalTokens || input + output + cacheRead + cacheWrite;
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : 0;
}

function belongsToSegment(assistant: Assistant, branch: readonly SessionEntry[]) {
  const boundary = branch.findLastIndex(
    (entry) =>
      entry.type === 'compaction' ||
      entry.type === 'context_edit' ||
      entry.type === 'branch_summary',
  );
  if (boundary < 0) return true;
  let match = -1;
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.type !== 'message' || entry.message.role !== 'assistant') continue;
    if (entry.message.timestamp !== assistant.timestamp) continue;
    if (!isDeepStrictEqual(entry.message, assistant)) continue;
    if (match !== -1) return false;
    match = index;
  }
  return match > boundary;
}

function measureRequest(
  messages: readonly AgentMessage[],
  model: ModelIdentity,
  estimate: Estimate,
  branch: readonly SessionEntry[],
  resolveSystem: SystemResolver,
  rewrittenAt?: AgentMessage,
  cost: Estimate = (message) => messageTokens(message, estimate),
) {
  let trailing = 0;
  let canUseReported = true;
  const systems: Extract<AgentMessage, { role: 'system' }>[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'system') {
      systems.push(message);
      canUseReported = false;
      continue;
    }
    if (
      message === rewrittenAt ||
      (canUseReported && message.role === 'custom' && permissionPrefixChanged(messages, index)) ||
      message.role === 'compactionSummary' ||
      message.role === 'branchSummary'
    )
      canUseReported = false;
    if (
      canUseReported &&
      message.role === 'assistant' &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error'
    ) {
      if (!sameModel(message, model)) canUseReported = false;
      else {
        const reported = measuredTokens(message);
        if (reported) {
          if (belongsToSegment(message, branch))
            return { tokens: reported + trailing, reported, trailing };
          canUseReported = false;
        }
      }
    }
    trailing += cost(message);
  }
  if (systems.length) {
    const current = resolveSystem(systems.reverse());
    if (current) trailing += cost(current);
  }
  return { tokens: trailing, reported: 0, trailing };
}

export async function estimateRequestUsage(
  messages: readonly AgentMessage[],
  model: ModelIdentity,
  estimate: Estimate,
  branch: readonly SessionEntry[],
  rewrittenAt?: AgentMessage,
) {
  const { getCurrentSystemMessage } = await import('@earendil-works/pi-ai');
  return measureRequest(messages, model, estimate, branch, getCurrentSystemMessage, rewrittenAt);
}

export function requestProjection(
  history: AgentMessage[],
  model: ModelIdentity & { contextWindow: number; maxTokens: number },
  base: Estimate,
  resolveSystem: SystemResolver,
  view?: RequestView,
  observe?: (stage: string, messages: readonly AgentMessage[], estimate: Estimate) => void,
) {
  const inputLimit = compactionWindow(model);
  const costs = new WeakMap<AgentMessage, number>();
  const estimate = (message: AgentMessage) => {
    const known = costs.get(message);
    if (known !== undefined) return known;
    const cost = messageTokens(message, base);
    costs.set(message, cost);
    return cost;
  };
  const trace: ProjectionTrace | undefined = observe
    ? (stage, messages) => observe(stage, messages, estimate)
    : undefined;
  const { messages: prepared, rewrittenAt } = prepareRequestHistory(
    visibleHistory(history, view),
    model.contextWindow,
    { model, inputLimit, estimate, trace },
  );
  const context = (messages: AgentMessage[]) =>
    view?.prefix ? withCollaborationPrompt(messages, view.prefix.collaboration) : messages;
  const fit = (messages: AgentMessage[]) => {
    const fitted = fitHistoryWindow(messages, inputLimit, estimate, resolveSystem, rewrittenAt);
    trace?.('history fit', fitted.messages);
    return view?.canReadSession === false
      ? fitted
      : fitEarlierReplies(history, fitted, inputLimit, estimate);
  };
  const measure = (fitted: ReturnType<typeof fit>, branch: readonly SessionEntry[]) =>
    measureRequest(
      fitted.messages,
      model,
      base,
      branch,
      resolveSystem,
      fitted.rewrittenAt,
      estimate,
    );
  return {
    prepared,
    inputLimit,
    context,
    fit,
    measure,
    estimate,
  };
}

type Usage = NonNullable<ReturnType<AgentSession['getContextUsage']>> & { estimated?: boolean };

export function projectedUsage(
  session: Pick<AgentSession, 'messages' | 'model' | 'sessionManager'>,
  usage: ReturnType<AgentSession['getContextUsage']>,
  view?: RequestView,
): Usage | undefined {
  if (!usage || !session.model || !piLoaded()) return usage;
  const { estimateTokens, getCurrentSystemMessage } = requirePiSync();
  const projection = requestProjection(
    session.messages,
    session.model,
    estimateTokens,
    getCurrentSystemMessage,
    view,
  );
  const fitted = projection.fit(projection.context(projection.prepared));
  const { tokens, reported } = projection.measure(fitted, session.sessionManager.getBranch());
  return {
    ...usage,
    tokens,
    percent: (tokens / usage.contextWindow) * 100,
    ...(!reported && { estimated: true }),
  };
}
