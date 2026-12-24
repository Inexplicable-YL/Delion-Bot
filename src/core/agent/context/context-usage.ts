import { prefixBound, signed, sameModel, type ModelIdentity } from './model-switch';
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
import { imageTokens, type ImagePricingModel, type ImageTokenLimits } from './image-tokens';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hostPorts } from '../../ports';
import { extraTokenUnits } from './text-cost';
import { countTokens } from './token-estimator';

export function messageTokens(
  message: AgentMessage,
  estimate: Estimate,
  modelId?: string,
  imageLimits?: ImageTokenLimits,
  model?: ImagePricingModel,
) {
  if (message.role === 'bashExecution' && message.excludeFromContext) return 0;
  const counter = hostPorts().tokenizer.counter(modelId);
  let tokens = 0;
  let extra = 0;
  const add = (text: string) => {
    if (counter) tokens += countTokens(counter, text);
    else extra += extraTokenUnits(text);
  };
  switch (message.role) {
    case 'user':
    case 'toolResult':
    case 'custom':
      if (message.role === 'toolResult' && counter) add(message.toolCallId);
      if (typeof message.content === 'string') add(message.content);
      else
        for (const block of message.content) {
          if (block.type === 'text') add(block.text);
          else if (block.type === 'image') {
            const size = imageTokens(block, imageLimits, model);
            if (counter && size !== undefined) tokens += size;
            else {
              const baseline = estimate({
                role: 'user',
                content: [block],
                timestamp: message.timestamp,
              });
              if (counter) tokens += baseline;
              else if (size !== undefined) tokens += size - baseline;
            }
          }
        }
      break;
    case 'assistant':
      for (const block of message.content) {
        if (block.type === 'text') add(block.text);
        else if (block.type === 'thinking') add(block.thinking);
        else if (block.type === 'toolCall') {
          if (counter) add(block.id);
          add(block.name);
          add(JSON.stringify(block.arguments));
        }
      }
      break;
    case 'system':
      if (typeof message.content === 'string') add(message.content);
      else for (const block of message.content) add(block.text);
      if (message.sections)
        for (const section of Object.values(message.sections)) if (section) add(section);
      if (message.toolsAdded) add(JSON.stringify(message.toolsAdded));
      break;
    case 'compactionSummary':
    case 'branchSummary':
      add(message.summary);
      break;
    case 'bashExecution':
      add(message.command);
      add(message.output);
      break;
  }
  if (counter) return tokens + 4;
  const base = estimate(message);
  return base ? Math.max(0, base + Math.ceil(extra / 4) + tokens) : 0;
}

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Estimate = (message: AgentMessage) => number;
type SystemResolver = typeof import('@earendil-works/pi-ai').getCurrentSystemMessage;

export function measuredTokens(message: Assistant) {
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
  cost: Estimate = (message) =>
    messageTokens(message, estimate, model.id, model.inputLimits?.images?.resize, model),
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

export function requestEstimate(
  model: ModelIdentity,
  base: Estimate,
  view?: RequestView,
): Estimate {
  const costs = new WeakMap<AgentMessage, number>();
  return (message) => {
    const known = costs.get(message);
    if (known !== undefined) return known;
    const remote =
      message.role === 'system' && message.toolsAdded?.length
        ? view?.calibration?.read(model, message.toolsAdded)
        : undefined;
    const cost =
      message.role === 'system' && remote !== undefined
        ? remote +
          messageTokens(
            { ...message, toolsAdded: undefined },
            base,
            model.id,
            model.inputLimits?.images?.resize,
            model,
          )
        : messageTokens(message, base, model.id, model.inputLimits?.images?.resize, model);
    costs.set(message, cost);
    return cost;
  };
}

export function requestTokens(
  messages: readonly AgentMessage[],
  estimate: Estimate,
  system: AgentMessage | undefined,
) {
  return messages.reduce(
    (sum, message) => (message.role === 'system' ? sum : sum + estimate(message)),
    system ? estimate(system) : 0,
  );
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
  const estimate = requestEstimate(model, base, view);
  const trace: ProjectionTrace | undefined = observe
    ? (stage, messages) => observe(stage, messages, estimate)
    : undefined;
  const { messages: prepared, rewrittenAt } = prepareRequestHistory(
    visibleHistory(history, view),
    model.contextWindow,
    { model, inputLimit, estimate, trace },
  );
  const preserve =
    prefixBound(model) ||
    prepared.some((message) => message.role === 'assistant' && signed(message));
  const context = (messages: AgentMessage[]) =>
    view?.prefix ? withCollaborationPrompt(messages, view.prefix.collaboration) : messages;
  const fit = (messages: AgentMessage[]) => {
    if (preserve) {
      const system = resolveSystem(messages.filter((message) => message.role === 'system'));
      return { messages, tokens: requestTokens(messages, estimate, system), rewrittenAt };
    }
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
    encoding: hostPorts().tokenizer.counter(model.id)?.encoding,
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
  const { tokens, reported, trailing } = projection.measure(
    fitted,
    session.sessionManager.getBranch(),
  );
  const measured = view?.usageCalibration
    ? view.usageCalibration.adjustMeasured(session.model, { tokens, reported, trailing })
    : { tokens, reported, trailing };
  return {
    ...usage,
    tokens: measured.tokens,
    percent: (measured.tokens / usage.contextWindow) * 100,
    ...((!reported || measured.trailing > 0) && { estimated: true }),
  };
}
