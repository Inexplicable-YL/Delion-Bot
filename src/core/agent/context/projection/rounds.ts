import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { ToolBatch, isMissingToolResult } from '../../session/repair';
import { resultRef, hasResultHistory } from '../result-ref';
import { resultIssues } from '../result-issues';
import { toolFacts } from '../../tools/execution-facts';
import { shortLabel } from '../text-navigation';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Result = Extract<AgentMessage, { role: 'toolResult' }>;
type Call = Extract<Assistant['content'][number], { type: 'toolCall' }>;

interface Round {
  start: number;
  end: number;
  assistant: Assistant;
  pairs: { call: Call; result: Result }[];
}

const readOnly = new Set(['read', 'find', 'ls', 'grep', 'web_search', 'web_fetch']);

function readRound(messages: readonly AgentMessage[], start: number, assistant: Assistant) {
  if (assistant.stopReason !== 'toolUse') return;
  if (
    assistant.content.some(
      (block) =>
        (block.type === 'thinking' && !!block.thinkingSignature) ||
        (block.type === 'toolCall' && !!block.thoughtSignature) ||
        (block.type === 'text' && !!block.text.trim()),
    )
  )
    return;
  const batch = new ToolBatch(assistant);
  if (
    !batch.pending.size ||
    batch.pending.size !== assistant.content.filter((block) => block.type === 'toolCall').length
  )
    return;
  const pairs: Round['pairs'] = [];
  let end = start;
  while (batch.pending.size) {
    const result = messages[++end];
    if (result?.role !== 'toolResult') return;
    const call = batch.pending.get(result.toolCallId);
    if (!call || !batch.accept(result) || isMissingToolResult(result)) return;
    if (!hasResultHistory(result.toolName) || resultIssues(result)) return;
    if (result.content.some((block) => block.type === 'image')) return;
    if (!readOnly.has(call.name) && call.name !== 'command') return;
    if (call.name === 'command') {
      const command = toolFacts(call.name, result.details)?.command;
      if (command?.exitCode !== 0 || command.taskId) return;
    }
    pairs.push({ call, result });
  }
  if (messages[end + 1]?.role === 'toolResult') return;
  return { assistant, start, end, pairs };
}

function record(round: Round): AgentMessage {
  const groups = new Map<string, string[]>();
  for (const { call, result } of round.pairs) {
    const refs = groups.get(call.name) ?? [];
    refs.push(resultRef(result));
    groups.set(call.name, refs);
  }
  const lines = [
    '[Earlier tool responses, use recall_output by ref. Check current state before acting.]',
  ];
  for (const [name, refs] of groups) {
    const label = name === 'command' ? 'command exit=0' : name;
    if (refs.length <= 4) {
      lines.push(label + ' ' + refs.join(' '));
    } else {
      lines.push(
        label + ' ' + refs.length + ' results. First and last refs: ' + refs[0] + ' ' + refs.at(-1),
      );
    }
  }
  const single = round.pairs.length === 1 ? round.pairs[0]!.call : undefined;
  if (single && readOnly.has(single.name) && typeof single.arguments.path === 'string')
    lines.push('Path: ' + JSON.stringify(shortLabel(single.arguments.path, 128)));
  return {
    role: 'custom',
    customType: 'delion-history',
    display: false,
    details: undefined,
    timestamp: round.assistant.timestamp,
    content: lines.join('\n'),
  };
}

export function fitToolRounds(
  messages: AgentMessage[],
  inputLimit: number,
  estimate: (message: AgentMessage) => number,
  systemTokens: number,
  previousRewrite: number,
) {
  const completed: Round[] = [];
  let previous: Round | undefined;
  let cursor = 0;
  let rewrittenAt = previousRewrite;
  let total = systemTokens;
  const replaced = new Map<number, AgentMessage>();
  const hidden = new Set<number>();
  const target = inputLimit - Math.min(2048, Math.floor(inputLimit / 10));
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (message.role === 'user' || message.role === 'assistant') {
      if (previous && previous.end < index) completed.push(previous);
      previous = message.role === 'assistant' ? readRound(messages, index, message) : undefined;
    }
    total += estimate(message);
    if (total <= inputLimit) continue;
    while (cursor < completed.length && total > target) {
      const round = completed[cursor++]!;
      const summary = record(round);
      let saved = -estimate(summary);
      for (let i = round.start; i <= round.end; i++) saved += estimate(messages[i]!);
      if (saved <= 0) continue;
      total -= saved;
      replaced.set(round.start, summary);
      for (let i = round.start + 1; i <= round.end; i++) hidden.add(i);
      rewrittenAt = Math.max(rewrittenAt, index);
    }
  }
  if (!replaced.size) return { messages, tokens: total, rewrittenAt: messages[previousRewrite] };
  const projected: AgentMessage[] = [];
  let anchor: AgentMessage | undefined;
  for (const [index, message] of messages.entries()) {
    if (hidden.has(index)) continue;
    const current = replaced.get(index) ?? message;
    if (index >= rewrittenAt) anchor ??= current;
    projected.push(current);
  }
  return { messages: projected, tokens: total, rewrittenAt: anchor };
}
