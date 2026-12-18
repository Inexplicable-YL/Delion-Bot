import { piLoaded, requirePiSync } from '../session/store';
import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import { imageTokens } from './image-tokens';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

export function textTokens(text: string) {
  return Math.ceil(Buffer.byteLength(text) / 4);
}

function extraBytes(text: string) {
  return Buffer.byteLength(text) - text.length;
}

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

export async function estimateRequestUsage(
  messages: readonly AgentMessage[],
  model: { id: string; provider: string },
  estimate: (message: AgentMessage) => number,
  branch: readonly SessionEntry[],
) {
  const boundary = branch.findLastIndex(
    (entry) => entry.type === 'compaction' || entry.type === 'context_edit',
  );
  let reportedAfterBoundary: Set<number> | undefined;
  if (boundary >= 0) {
    reportedAfterBoundary = new Set();
    for (let index = boundary + 1; index < branch.length; index++) {
      const entry = branch[index]!;
      if (entry.type === 'message' && entry.message.role === 'assistant')
        reportedAfterBoundary.add(entry.message.timestamp);
    }
  }
  let trailing = 0;
  let canUseReported = true;
  const systems: Extract<AgentMessage, { role: 'system' }>[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === 'compactionSummary' || message.role === 'branchSummary')
      canUseReported = false;
    if (
      canUseReported &&
      message.role === 'assistant' &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error'
    ) {
      if (
        message.model !== model.id ||
        message.provider !== model.provider ||
        (reportedAfterBoundary && !reportedAfterBoundary.has(message.timestamp))
      )
        canUseReported = false;
      else {
        const usage = message.usage;
        const reported =
          usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
        if (reported > 0) {
          for (const system of systems) trailing += messageTokens(system, estimate);
          return { tokens: reported + trailing, reported, trailing };
        }
      }
    }
    if (message.role === 'system') systems.push(message);
    else trailing += messageTokens(message, estimate);
  }
  if (systems.length) {
    const { getCurrentSystemMessage } = await import('@earendil-works/pi-ai');
    const current = getCurrentSystemMessage(systems.reverse());
    if (current) trailing += messageTokens(current, estimate);
  }
  return { tokens: trailing, reported: 0, trailing };
}

export function projectedUsage(
  session: Pick<AgentSession, 'messages'>,
  usage: ReturnType<AgentSession['getContextUsage']>,
) {
  if (usage?.tokens == null || !piLoaded()) return usage;
  const { estimateTokens } = requirePiSync();
  const messages = session.messages;
  let tokens = usage.tokens;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (
      message.role === 'assistant' &&
      message.stopReason !== 'error' &&
      message.stopReason !== 'aborted'
    ) {
      const { totalTokens, input, output, cacheRead, cacheWrite } = message.usage;
      if (totalTokens || input + output + cacheRead + cacheWrite > 0) break;
    }
    if (message.role === 'system') continue;
    const original = estimateTokens(message);
    tokens += messageTokens(message, estimateTokens, original) - original;
  }
  if (tokens === usage.tokens) return usage;
  return { ...usage, tokens, percent: (tokens / usage.contextWindow) * 100 };
}
