import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hasResultHistory, resultRef } from './result-history';

const trimmable = (name: string) => name === 'recall_output' || hasResultHistory(name);

type Result = Extract<AgentMessage, { role: 'toolResult' }>;

const omission = '\n[Older output shortened. Read the source again if needed.]\n';

function resultSize(message: Result) {
  let size = 0;
  let blocks = 0;
  for (const block of message.content) {
    if (block.type !== 'text') continue;
    if (blocks++) size++;
    size += Buffer.byteLength(block.text);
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

function shortenedResult(message: Result, budget: number) {
  const parts = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const marker = hasResultHistory(message.toolName)
    ? '\n[Older output shortened. Use recall_output with ref ' +
      resultRef(message) +
      ' for the saved text.]\n'
    : omission;
  const { first, last } = preview(parts, budget, marker, parts.length > 1);
  const content: Result['content'] = [];
  let index = 0;
  for (const block of message.content) {
    if (block.type !== 'text') content.push(block);
    else if (++index === 1) content.push({ ...block, text: first });
    else if (index === parts.length && last) content.push({ ...block, text: last });
  }
  return { ...message, content };
}

export function trimOlderResults(messages: AgentMessage[], window: number) {
  const olderLimit = Math.max(1024, Math.min(8192, Math.floor(window / 8)));
  const boundary = Math.floor(messages.length / 8) * 8 - 8;
  const budget = Math.max(4096, Math.floor(window * 2));
  const parts: { index: number; message: Result; size: number }[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'toolResult' || !trimmable(message.toolName)) continue;
    const size = resultSize(message);
    if (!size) continue;
    parts.push({ index, message, size });
  }
  const prepared = messages.slice();
  if (!parts.length) return messages;
  const reserve = Math.min(256, Math.floor(budget / 2 / parts.length));
  let remaining = budget;
  for (const part of parts) remaining -= Math.min(part.size, reserve);
  for (let i = parts.length - 1; i >= 0; i--) {
    const { index, message, size } = parts[i]!;
    remaining += Math.min(size, reserve);
    const limit =
      index < boundary && !message.isError ? Math.min(olderLimit, remaining) : remaining;
    if (size > limit) prepared[index] = shortenedResult(message, limit);
    remaining -= Math.min(size, limit);
  }
  return prepared;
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
    if (message.role === 'toolResult' && trimmable(message.toolName)) {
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
