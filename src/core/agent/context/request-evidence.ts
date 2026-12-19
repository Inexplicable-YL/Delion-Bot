import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { chatInputLabel } from '../../protocol/chat-input';
import { splitMeta } from '../session/message-input';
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

export function requestExcerpt(parts: readonly string[], budget: number) {
  if (!parts.length) return '';
  if (parts.length === 1) return textExcerpt(parts[0]!, budget);
  const separator = '\n\n';
  let needed = (parts.length - 1) * separator.length;
  for (const part of parts) {
    needed += Buffer.byteLength(part);
    if (needed > budget) break;
  }
  if (needed <= budget) return parts.join(separator);
  const first = parts[0]!;
  const omitted = '\n\n[Intervening user updates omitted]';
  const opening = Math.min(Buffer.byteLength(first), Math.floor(budget / 3));
  let remaining = budget;
  const selected: string[] = [];
  for (let index = parts.length - 1; index > 0; index--) {
    const reserve = index > 1 ? omitted.length : 0;
    const available = remaining - opening - separator.length - reserve;
    if (available < 32 && Buffer.byteLength(parts[index]!) > available) break;
    const value = textExcerpt(parts[index]!, available);
    selected.push(value);
    remaining -= Buffer.byteLength(value) + separator.length;
  }
  const marker = selected.length < parts.length - 1 ? omitted : '';
  const head = textExcerpt(first, remaining - marker.length);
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
  const available = budget - Buffer.byteLength(header);
  if (available < 34) return '';
  let upper = available - 2;
  let quoted = JSON.stringify(requestExcerpt(parts, upper));
  if (Buffer.byteLength(quoted) <= available) return header + quoted;
  let lower = 32;
  let fitted = '';
  while (lower <= upper) {
    const size = Math.floor((upper + lower) / 2);
    quoted = JSON.stringify(requestExcerpt(parts, size));
    if (Buffer.byteLength(quoted) <= available) {
      fitted = quoted;
      lower = size + 1;
    } else upper = size - 1;
  }
  return fitted ? header + fitted : '';
}
