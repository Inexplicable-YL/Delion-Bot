import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { chatInputLabel } from '../../protocol/chat-input';
import { splitMeta } from '../session/message-input';
import { priorityExcerpt } from './highlights/excerpt';
import { textExcerpt } from './result-budget';

type RequestHistory = {
  requestTurn?: string;
  request: string;
};

type User = Extract<AgentMessage, { role: 'user' }>;

function userRequest(message: User) {
  const blocks =
    typeof message.content === 'string'
      ? [message.content]
      : message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const first = splitMeta(blocks[0] ?? '');
  const text =
    first.rest === undefined ? blocks.join('\n') : chatInputLabel(first.text, first.meta.tokens);
  return { turn: first.meta.turnId, body: text.trim() };
}

export function compactedRequest(
  branch: readonly SessionEntry[],
  firstKeptEntryId: string,
  projected: readonly AgentMessage[] = [],
) {
  const cut = branch.findLastIndex((entry) => entry.id === firstKeptEntryId);
  if (cut < 0) return;
  const edited = new Set<string>();
  for (let index = cut; index < branch.length; index++) {
    const entry = branch[index]!;
    if (entry.type === 'context_edit') edited.add(entry.targetId);
  }
  const parts: string[] = [];
  let requestTurn: string | undefined;
  for (let index = cut - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.type === 'branch_summary' || entry.type === 'context_edit') {
      if (!requestTurn) return { requestTurn, parts, reset: true };
      break;
    }
    if (entry.type !== 'message' || entry.message.role !== 'user') continue;
    if (edited.has(entry.id)) {
      const latest = latestRequest(projected);
      return { requestTurn: latest.requestTurn, parts: latest.parts, reset: true };
    }
    const { turn, body } = userRequest(entry.message);
    if (requestTurn && turn !== requestTurn) break;
    requestTurn = turn;
    if (body) parts.push(body);
    if (!turn) return { requestTurn, parts };
  }
  if (parts.length || requestTurn) return { requestTurn, parts: parts.reverse() };
}

export function latestRequest(messages: readonly AgentMessage[], previous?: RequestHistory) {
  const parts: string[] = [];
  let latestUser = -1;
  let requestTurn: string | undefined;
  let boundary = false;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'branchSummary' || message.role === 'compactionSummary') {
      boundary = true;
      break;
    }
    if (message.role !== 'user') continue;
    const { turn, body } = userRequest(message);
    if (latestUser < 0) {
      latestUser = index;
      requestTurn = turn;
    } else if (!turn || turn !== requestTurn) break;
    if (body) parts.push(body);
    if (!turn) break;
  }
  const continuing =
    !boundary && (latestUser < 0 || Boolean(requestTurn && requestTurn === previous?.requestTurn));
  if (continuing && latestUser < 0) requestTurn = previous?.requestTurn;
  if (continuing && previous?.request) parts.push(previous.request);
  return { latestUser, requestTurn, continuing, parts: parts.reverse() };
}

function encodedBytes(value: string) {
  return Buffer.byteLength(JSON.stringify(value)) - 2;
}

function quotedExcerpt(text: string, budget: number) {
  if (text.length <= budget && encodedBytes(text) <= budget) return text;
  const marker = '...';
  if (budget <= marker.length) return marker.slice(0, budget);
  const available = budget - marker.length;
  const headBudget = Math.ceil(available / 2);
  let head = 0;
  let used = 0;
  for (const point of text) {
    const cost = encodedBytes(point);
    if (used + cost > headBudget) break;
    used += cost;
    head += point.length;
  }
  let tail = text.length;
  while (tail > head) {
    let next = tail - 1;
    if (
      next > head &&
      /[\udc00-\udfff]/.test(text[next]!) &&
      /[\ud800-\udbff]/.test(text[next - 1]!)
    )
      next--;
    const cost = encodedBytes(text.slice(next, tail));
    if (used + cost > available) break;
    used += cost;
    tail = next;
  }
  return text.slice(0, head) + marker + text.slice(tail);
}

export function requestExcerpt(parts: readonly string[], budget: number, quoted = false) {
  if (!parts.length || !budget) return '';
  const bytes = quoted ? encodedBytes : Buffer.byteLength;
  const excerpt = (text: string, limit: number) =>
    priorityExcerpt(text, 'user', limit, bytes) ??
    (quoted ? quotedExcerpt : textExcerpt)(text, limit);
  if (parts.length === 1) return excerpt(parts[0]!, budget);
  const separator = '\n\n';
  const separatorBytes = bytes(separator);
  let needed = (parts.length - 1) * separatorBytes;
  for (const part of parts) {
    if (part.length > budget) {
      needed = budget + 1;
      break;
    }
    needed += bytes(part);
    if (needed > budget) break;
  }
  if (needed <= budget) return parts.join(separator);
  const first = parts[0]!;
  const omitted = '\n\n[... updates omitted ...]';
  const omittedBytes = bytes(omitted);
  const opening = Math.min(first.length > budget ? budget : bytes(first), Math.floor(budget / 3));
  if (budget < opening + separatorBytes + omittedBytes + 16) return excerpt(parts.at(-1)!, budget);
  let remaining = budget;
  const selected: string[] = [];
  for (let index = parts.length - 1; index > 0; index--) {
    const reserve = index > 1 ? omittedBytes : 0;
    const available = remaining - opening - separatorBytes - reserve;
    const part = parts[index]!;
    if (available < 32 && selected.length && (part.length > available || bytes(part) > available))
      break;
    const value = excerpt(part, available);
    selected.push(value);
    remaining -= bytes(value) + separatorBytes;
  }
  const marker = selected.length < parts.length - 1 ? omitted : '';
  const head = excerpt(first, remaining - bytes(marker));
  return [head + marker, ...selected.reverse()].join(separator);
}

export function requestEvidence(
  messages: readonly AgentMessage[],
  window: number,
  original?: ReturnType<typeof compactedRequest>,
) {
  const { requestTurn, parts } = original ?? latestRequest(messages);
  if (!parts.length) return '';
  const budget = Math.min(4096, Math.max(256, Math.floor(window / 8)));
  const source = requestTurn ? ' (turnId ' + JSON.stringify(requestTurn) + ')' : '';
  const header =
    'Latest user wording in summarized history' +
    source +
    '. Historical reference only; later instructions take precedence:\n';
  const available = budget - Buffer.byteLength(header) - 2;
  if (available < 32) return '';
  return header + JSON.stringify(requestExcerpt(parts, available, true));
}
