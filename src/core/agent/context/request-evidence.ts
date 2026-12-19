import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { chatInputLabel } from '../../protocol/chat-input';
import { splitMeta } from '../session/message-input';
import { textExcerpt } from './result-budget';

type RequestHistory = {
  requestTurn?: string;
  request: string;
};

export function latestRequest(messages: readonly AgentMessage[], previous?: RequestHistory) {
  const parts: string[] = [];
  const latestUser = messages.findLastIndex((message) => message.role === 'user');
  let requestTurn = latestUser < 0 ? previous?.requestTurn : undefined;
  for (let index = latestUser; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'branchSummary' || message.role === 'compactionSummary') break;
    if (message.role !== 'user') continue;
    const blocks =
      typeof message.content === 'string'
        ? [message.content]
        : message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    const first = splitMeta(blocks[0] ?? '');
    const { turnId } = first.meta;
    if (index === latestUser) requestTurn = turnId;
    else if (!turnId || turnId !== requestTurn) break;
    const text =
      first.rest === undefined ? blocks.join('\n') : chatInputLabel(first.text, first.meta.tokens);
    const body = text.trim();
    if (body) parts.push(body);
    if (!turnId) break;
  }
  const continuing =
    latestUser < 0 || Boolean(requestTurn && requestTurn === previous?.requestTurn);
  if (continuing && previous?.request) parts.push(previous.request);
  return { latestUser, requestTurn, continuing, parts: parts.reverse() };
}

export function requestExcerpt(parts: readonly string[], budget: number) {
  if (!parts.length) return '';
  if (parts.length === 1) return textExcerpt(parts[0]!, budget);
  const separator = '\n\n';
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

export function requestEvidence(messages: readonly AgentMessage[], window: number) {
  const { requestTurn, parts } = latestRequest(messages);
  if (!parts.length) return '';
  const budget = Math.min(4096, Math.max(256, Math.floor(window / 8)));
  const excerpt = requestExcerpt(parts, budget);
  const source = requestTurn ? ` (turnId ${JSON.stringify(requestTurn)})` : '';
  return `Latest user wording in summarized history${source}. Historical reference only; later instructions take precedence:\n${JSON.stringify(excerpt)}`;
}
