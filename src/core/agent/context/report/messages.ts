import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  imageDimensions,
  imageTokens,
  type ImagePricingModel,
  type ImageTokenLimits,
} from '../image-tokens';
import { hasResultHistory, resultRef } from '../result-ref';
import { resultIssues } from '../result-issues';
import { isMissingToolResult } from '../../session/repair';
import { messageCategory } from '../footprint';
import { shortLabel } from '../text-navigation';

type Estimate = (message: AgentMessage) => number;
type ToolResult = Extract<AgentMessage, { role: 'toolResult' }>;

function toolAddress(message: ToolResult) {
  const tool = shortLabel(message.toolName, 128);
  if (isMissingToolResult(message)) return { tool, missing: true };
  return {
    tool,
    ...(hasResultHistory(message.toolName) && { ref: resultRef(message) }),
    ...(resultIssues(message) && { issue: true }),
  };
}

function matchesTool(message: AgentMessage, tool: string) {
  if (message.role === 'assistant')
    return message.content.some((block) => block.type === 'toolCall' && block.name === tool);
  return message.role === 'toolResult' && message.toolName === tool;
}

export function messageCosts(messages: readonly AgentMessage[], estimate: Estimate, tool?: string) {
  const rows = [];
  let turn = 0;
  for (const [position, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (message.role === 'user') turn++;
    if (tool && !matchesTool(message, tool)) continue;
    const tokens = estimate(message);
    if (!tokens) continue;
    const calls =
      message.role === 'assistant'
        ? message.content.filter((block) => block.type === 'toolCall')
        : undefined;
    rows.push({
      position,
      turn,
      role: message.role,
      category: messageCategory(message),
      tokens,
      ...(message.role === 'toolResult' && toolAddress(message)),
      ...(calls?.length && {
        calls: calls.length,
        tools: [...new Set(calls.map((call) => call.name))]
          .slice(0, 4)
          .map((name) => shortLabel(name, 96)),
      }),
    });
  }
  return rows.sort((a, b) => b.tokens - a.tokens || a.position - b.position);
}

function emptyTurn(turn: number, start: number) {
  return {
    turn,
    start,
    end: start,
    tokens: 0,
    messages: 0,
    calls: 0,
    results: 0,
    issues: 0,
    images: 0,
    outputTokens: 0,
    callTokens: 0,
  };
}
export function turnCosts(messages: readonly AgentMessage[], estimate: Estimate) {
  const rows = [];
  let current = emptyTurn(0, 0);
  for (const [position, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      if (current.messages) rows.push(current);
      current = emptyTurn(current.turn + 1, position);
    }
    const tokens = estimate(message);
    if (!tokens) continue;
    if (!current.messages) current.start = position;
    current.messages++;
    current.tokens += tokens;
    current.end = position;
    if (message.role === 'assistant') {
      const calls = message.content.filter((block) => block.type === 'toolCall');
      current.calls += calls.length;
      if (calls.length) current.callTokens += estimate({ ...message, content: calls });
    }
    if (message.role === 'toolResult') {
      current.results++;
      current.outputTokens += tokens;
      if (resultIssues(message)) current.issues++;
    }
    if (message.role === 'user' || message.role === 'toolResult' || message.role === 'custom') {
      if (typeof message.content !== 'string')
        current.images += message.content.filter((block) => block.type === 'image').length;
    }
  }
  if (current.messages) rows.push(current);
  return rows;
}

export function mediaCosts(
  messages: readonly AgentMessage[],
  estimate: Estimate,
  tool?: string,
  imageLimits?: ImageTokenLimits,
  model?: ImagePricingModel,
) {
  const rows = [];
  let turn = 0;
  for (const [position, message] of messages.entries()) {
    if (message.role === 'user') turn++;
    if (message.role !== 'user' && message.role !== 'toolResult' && message.role !== 'custom')
      continue;
    if (tool && !matchesTool(message, tool)) continue;
    if (typeof message.content === 'string') continue;
    for (const [index, block] of message.content.entries()) {
      if (block.type !== 'image') continue;
      const dimensions = imageDimensions(block.data);
      const tokens = imageTokens(block, imageLimits, model);
      rows.push({
        position,
        block: index,
        turn,
        role: message.role,
        ...(message.role === 'toolResult' && toolAddress(message)),
        mime: shortLabel(block.mimeType, 64),
        ...dimensions,
        tokens:
          tokens ?? estimate({ role: 'user', timestamp: message.timestamp, content: [block] }),
        ...(tokens === undefined && { fallback: true }),
      });
    }
  }
  return rows;
}
