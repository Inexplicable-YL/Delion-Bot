import { imageDimensions, type ImageTokenLimits } from './image-tokens';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isMissingToolResult } from '../session/repair';
import { segmentStart } from './request-prefix';
import { shortenedResult } from './result-budget';
import { hasResultHistory } from './result-history';
import { resultIssues } from './result-issues';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
export type ModelIdentity = {
  id: string;
  provider: string;
  api?: string;
  input?: readonly string[];
  inputLimits?: { images?: { resize?: ImageTokenLimits; maxPerMessage?: number } };
  thinkingPrefixBinding?: boolean;
};

export function sameModel(message: Assistant, model: ModelIdentity) {
  return (
    message.model === model.id &&
    message.provider === model.provider &&
    (!model.api || message.api === model.api)
  );
}

export function prefixBound(model: ModelIdentity) {
  return (
    model.thinkingPrefixBinding ?? (model.api === 'anthropic-messages' || /claude/i.test(model.id))
  );
}

export function signed(message: Assistant) {
  return message.content.some((block) =>
    block.type === 'thinking'
      ? Boolean(block.thinkingSignature)
      : block.type === 'toolCall' && Boolean(block.thoughtSignature),
  );
}

export function unsigned(message: Assistant) {
  const content: Assistant['content'] = [];
  for (const block of message.content) {
    if (block.type === 'thinking') continue;
    if (block.type === 'toolCall' && block.thoughtSignature) {
      const call = { ...block };
      delete call.thoughtSignature;
      content.push(call);
    } else content.push(block);
  }
  return { ...message, content };
}

export function replayForModel(messages: AgentMessage[], model: ModelIdentity) {
  let projected: AgentMessage[] | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant' || sameModel(message, model)) continue;
    if (
      !message.content.some(
        (block) =>
          block.type === 'thinking' || (block.type === 'toolCall' && block.thoughtSignature),
      )
    )
      continue;
    projected ??= messages.slice();
    projected[index] = unsigned(message);
  }
  return projected ?? messages;
}

type HistoricalMedia = Extract<AgentMessage, { role: 'user' | 'toolResult' }>;
type MediaCandidate = { index: number; message: HistoricalMedia; round: number; tokens: number };

function omitImages(message: HistoricalMedia) {
  if (typeof message.content === 'string') return message;
  let ordinal = 0;
  const content = message.content.map((block) => {
    if (block.type !== 'image') return block;
    const dimensions = imageDimensions(block.data);
    const size = dimensions ? ' ' + dimensions.width + 'x' + dimensions.height : '';
    const source = message.role === 'user' ? 'user attachment' : 'tool output';
    return {
      type: 'text' as const,
      text: '[Earlier ' + source + ' image ' + ++ordinal + size + ' omitted after model switch]',
    };
  });
  return { ...message, content };
}

type Candidate = {
  index: number;
  round: number;
  tokens: number;
  result: Extract<AgentMessage, { role: 'toolResult' }>;
};

export function projectPreviousModel(
  messages: AgentMessage[],
  model: ModelIdentity,
  inputLimit: number,
  estimate: (message: AgentMessage) => number,
) {
  const start = segmentStart(messages);
  let last = -1;
  for (let i = messages.length - 1; i >= start; i--) {
    const message = messages[i]!;
    if (
      message.role !== 'assistant' ||
      message.stopReason === 'error' ||
      message.stopReason === 'aborted'
    )
      continue;
    if (!sameModel(message, model)) {
      last = i;
      break;
    }
  }
  if (last < 0 || inputLimit <= 0) return messages;
  while (messages[last + 1]?.role === 'toolResult') last++;
  let tokens = 0;
  let round = 0;
  const candidates: Candidate[] = [];
  const media: MediaCandidate[] = [];
  const textOnly = model.input !== undefined && !model.input.includes('image');
  for (let index = start; index <= last; index++) {
    const message = messages[index]!;
    if (message.role === 'assistant') {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
      if (message.content.some((block) => block.type === 'toolCall')) round++;
      tokens += estimate(message);
      continue;
    }
    if (message.role !== 'toolResult' && message.role !== 'user') continue;
    const hasImages =
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image');
    if (message.role === 'user' && !hasImages) continue;
    const size = estimate(message);
    if (hasImages) media.push({ index, round, message, tokens: size });
    if (message.role === 'user') {
      tokens += Math.max(0, size - estimate(omitImages(message)));
      continue;
    }
    tokens += size;
    if (size < 256 || isMissingToolResult(message) || !hasResultHistory(message.toolName)) continue;
    candidates.push({ index, round, tokens: size, result: message });
  }
  const high = Math.floor(inputLimit * 0.65);
  if (tokens <= high && (!textOnly || !media.length)) return messages;
  const target = Math.floor(inputLimit / 2);
  let projected: AgentMessage[] | undefined;
  const oldScreens = media.filter(
    (item) => item.message.role === 'toolResult' && item.round <= round - 5,
  );
  const recentScreens = media.filter(
    (item) => item.message.role === 'toolResult' && item.round > round - 5,
  );
  const attachments = media.filter((item) => item.message.role === 'user');
  for (const item of [...oldScreens, ...recentScreens, ...attachments]) {
    if (!textOnly && tokens <= target) break;
    const preview = omitImages(item.message);
    const saved = item.tokens - estimate(preview);
    if (!textOnly && saved <= 0) continue;
    projected ??= messages.slice();
    projected[item.index] = preview;
    tokens -= Math.max(0, saved);
  }
  if (tokens <= high) return projected ?? messages;
  const older: Candidate[] = [];
  const recent: Candidate[] = [];
  const issues: Candidate[] = [];
  for (const item of candidates) {
    if (resultIssues(item.result)) issues.push(item);
    else if (item.round <= round - 5) older.push(item);
    else recent.push(item);
  }
  for (const group of [older, recent, issues]) {
    if (tokens <= high) break;
    for (const item of group) {
      if (tokens <= target) break;
      const current = projected?.[item.index] ?? item.result;
      if (current.role !== 'toolResult') continue;
      const preview = shortenedResult(current, group === issues ? 1024 : 512);
      const saved = (current === item.result ? item.tokens : estimate(current)) - estimate(preview);
      if (saved <= 0) continue;
      projected ??= messages.slice();
      projected[item.index] = preview;
      tokens -= saved;
    }
  }
  return projected ?? messages;
}
