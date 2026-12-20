import { fitTokenExcerpt, projectionCost } from './text-cost';
import { evidencePreview } from './projection/preview';
import { resultIssues } from './result-issues';
import { isMissingToolResult } from '../session/repair';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hasResultHistory, recoveryHint } from './result-history';

const trimmable = (name: string) => name === 'recall_output' || hasResultHistory(name);

type Result = Extract<AgentMessage, { role: 'toolResult' }>;

const omission = '\n[Older output shortened. Read the source again if needed.]\n';

function resultSize(message: Result, measure: (text: string) => number = Buffer.byteLength) {
  let size = 0;
  let blocks = 0;
  for (const block of message.content) {
    if (block.type !== 'text') continue;
    if (blocks++) size++;
    size += measure(block.text);
  }
  return size;
}

function textEdge(parts: readonly string[], budget: number, tail: boolean) {
  if (!budget) return '';
  const pieces: string[] = [];
  let remaining = budget;
  for (let n = 0; n < parts.length && remaining > 0; n++) {
    if (n) {
      pieces.push('\n');
      remaining--;
    }
    if (!remaining) break;
    const text = parts[tail ? parts.length - 1 - n : n]!;
    const sample = tail ? text.slice(-remaining - 1) : text.slice(0, remaining + 1);
    const bytes = Buffer.from(sample);
    if (bytes.length <= remaining) {
      pieces.push(text);
      remaining -= bytes.length;
      continue;
    }
    let cut = tail ? bytes.length - remaining : remaining;
    while ((bytes[cut]! & 0xc0) === 0x80) cut += tail ? 1 : -1;
    pieces.push(tail ? bytes.toString('utf8', cut) : bytes.toString('utf8', 0, cut));
    break;
  }
  return (tail ? pieces.reverse() : pieces).join('');
}

function preview(parts: readonly string[], budget: number, marker: string, split: boolean) {
  const available = budget - Buffer.byteLength(marker);
  if (available < 0) return { first: budget >= 3 ? '...' : '', last: '' };
  const keep = Math.max(0, available - (split ? 1 : 0));
  const head = Math.floor(keep * 0.55);
  const first = textEdge(parts, head, false) + marker;
  const last = textEdge(parts, keep - head, true);
  return split ? { first, last } : { first: first + last, last: '' };
}

export function textExcerpt(text: string, budget: number) {
  if (Buffer.byteLength(text) <= budget) return text;
  return preview([text], budget, '\n[... excerpted ...]\n', false).first;
}

export function shortenedResult(message: Result, budget: number) {
  const parts = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const hint = recoveryHint(message);
  const offset =
    message.toolName === 'run_code' ? resultIssues(message)?.firstCallOffset : undefined;
  const child =
    offset === undefined
      ? ''
      : ' Review child issues with callOffset ' + offset + ' and issuesOnly true.';
  const marker = '\n[Older output shortened. ' + hint + ']\n';
  const detailed = '\n[Older output shortened. ' + hint + child + ']\n';
  let notice = child && Buffer.byteLength(detailed) <= budget ? detailed : marker;
  const available = budget - Buffer.byteLength(notice);
  if (parts.length === 1 && available >= 256) {
    const evidence = evidencePreview(message, parts[0]!, available);
    if (evidence?.body && Buffer.byteLength(evidence.body) <= available) {
      return {
        ...message,
        content: message.content.map((block) => {
          if (block.type !== 'text') return block;
          return { ...block, text: notice + evidence.body };
        }),
      };
    }
    if (evidence?.insert) {
      const candidate = notice + evidence.insert + '\n';
      if (Buffer.byteLength(candidate) <= budget - 96) notice = candidate;
    }
  }
  const { first, last } = preview(parts, budget, notice, parts.length > 1);
  const content: Result['content'] = [];
  let index = 0;
  for (const block of message.content) {
    if (block.type !== 'text') content.push(block);
    else if (++index === 1) content.push({ ...block, text: first });
    else if (index === parts.length && last) content.push({ ...block, text: last });
  }
  return { ...message, content };
}

type ResultAllocation = {
  index: number;
  message: Result;
  size: number;
  limit: number;
};

export function trimOlderResults(messages: AgentMessage[], window: number) {
  return budgetResults(messages, window).messages;
}

export function budgetResults(messages: AgentMessage[], window: number, modelId?: string) {
  const measure = (text: string) => projectionCost(text, modelId);
  const budget = Math.max(1024, Math.floor(window / 2));
  const headroom = Math.floor(budget / 8);
  const successes: ResultAllocation[] = [];
  const issues: ResultAllocation[] = [];
  const previewLimit = Math.min(2048, Math.max(256, Math.floor(window / 32)));
  const tiers = [previewLimit, 64, 32, 0].flatMap((limit) => [
    { limit, results: successes, cursor: 0 },
    { limit, results: issues, cursor: 0 },
  ]);
  let used = 0;
  let pressured = false;
  let lastAssistant = -1;
  let lastRewrite = -1;
  for (const [index, message] of messages.entries()) {
    if (
      message.role === 'assistant' &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error'
    )
      lastAssistant = index;
    if (
      message.role !== 'toolResult' ||
      !trimmable(message.toolName) ||
      isMissingToolResult(message)
    )
      continue;
    const size = resultSize(message, measure);
    if (!size) continue;
    if (used + size > budget) {
      pressured = true;
      const target = Math.max(0, budget - headroom - size);
      for (const tier of tiers) {
        const floor = tier.limit < 64 ? Math.max(target, Math.floor(budget / 2)) : target;
        while (used > floor && tier.cursor < tier.results.length) {
          const part = tier.results[tier.cursor++]!;
          if (part.limit <= tier.limit) continue;
          if (part.index < lastAssistant) lastRewrite = index;
          used -= part.limit - tier.limit;
          part.limit = tier.limit;
        }
        if (used <= target) break;
      }
    }
    const available = budget - used;
    const limit = size > available ? Math.max(0, available - headroom) : size;
    const results = resultIssues(message) ? issues : successes;
    results.push({ index, message, size, limit });
    used += limit;
  }
  if (!pressured) return { messages, rewrittenAt: undefined };
  const prepared = messages.slice();
  for (const results of [successes, issues])
    for (const { index, message, size, limit } of results) {
      if (limit >= size) continue;
      prepared[index] = fitTokenExcerpt(
        limit,
        (bytes) => shortenedResult(message, bytes),
        (preview) => resultSize(preview, measure),
      );
    }
  return { messages: prepared, rewrittenAt: prepared[lastRewrite] };
}

type SummaryPart = {
  size: number;
  apply: (budget: number) => void;
};

const bulkyArguments = new Set([
  'content',
  'edits',
  'oldText',
  'newText',
  'code',
  'args',
  'arguments',
  'command',
]);

export function prepareSummaryResults(messages: AgentMessage[], window: number) {
  const prepared = messages.slice();
  const parts: SummaryPart[] = [];
  for (const [index, message] of messages.entries()) {
    if (
      message.role === 'toolResult' &&
      trimmable(message.toolName) &&
      !isMissingToolResult(message)
    ) {
      const size = resultSize(message);
      if (size)
        parts.push({
          size,
          apply: (budget) => {
            prepared[index] = shortenedResult(message, budget);
          },
        });
    }
    if (message.role !== 'assistant') continue;
    for (const [blockIndex, call] of message.content.entries()) {
      if (call.type !== 'toolCall') continue;
      for (const [key, value] of Object.entries(call.arguments)) {
        if (!bulkyArguments.has(key) && !call.name.startsWith('mcp_')) continue;
        if (
          key === 'path' ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          value == null
        )
          continue;
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        const size = Buffer.byteLength(text);
        if (!size) continue;
        parts.push({
          size,
          apply: (budget) => {
            const current = prepared[index] as typeof message;
            const content = current.content.slice();
            const block = content[blockIndex]!;
            if (block.type !== 'toolCall') return;
            content[blockIndex] = {
              ...block,
              arguments: {
                ...block.arguments,
                [key]: preview([text], budget, omission, false).first,
              },
            };
            prepared[index] = { ...message, content };
          },
        });
      }
    }
  }
  let remaining = Math.max(4096, Math.floor(window));
  if (parts.reduce((sum, part) => sum + part.size, 0) <= remaining) return messages;
  parts.sort((left, right) => left.size - right.size);
  for (const [rank, part] of parts.entries()) {
    const share = Math.floor(remaining / (parts.length - rank));
    if (part.size > share) part.apply(share);
    remaining -= Math.min(share, part.size);
  }
  return prepared;
}
