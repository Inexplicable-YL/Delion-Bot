import { randomUUID } from 'node:crypto';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import type { WorkspaceChat } from '../../protocol/agent';
import { hookEvents, type HookRun } from '../../protocol/hook-preferences';
import { readRepairNotices, type RepairNotice } from '../session/integrity/notice';

const entryType = 'nisyro-hook-notice';
const schema = z.object({
  id: z.string(),
  event: z.enum(hookEvents),
  sessionId: z.string(),
  turnId: z.string().optional(),
  name: z.string(),
  text: z.string(),
  at: z.number(),
});

export type HookNotice = z.output<typeof schema>;
export type SessionNotice = HookNotice | RepairNotice;
type ChatMessage = WorkspaceChat['messages'][number];

export function makeNotice(run: HookRun, text: string): HookNotice {
  return {
    id: randomUUID(),
    event: run.event,
    sessionId: run.sessionId,
    turnId: run.turnId,
    at: run.at + run.duration,
    name: run.name,
    text,
  };
}

export function storeNotice(
  manager: Pick<SessionManager, 'appendCustomEntry'>,
  notice: HookNotice,
) {
  manager.appendCustomEntry(entryType, notice);
}

export function readNotices(branch: readonly SessionEntry[], sessionId?: string): SessionNotice[] {
  const records = new Map<string, HookNotice>();
  for (const entry of branch) {
    if (entry.type !== 'custom' || entry.customType !== entryType) continue;
    const parsed = schema.safeParse(entry.data);
    if (!parsed.success) continue;
    if (sessionId && parsed.data.sessionId !== sessionId) continue;
    records.set(parsed.data.id, parsed.data);
  }
  return [...records.values(), ...readRepairNotices(branch)];
}

export function activeNotices(branch: readonly SessionEntry[], sessionId: string) {
  const boundary = branch.findLastIndex((entry) => entry.type === 'compaction');
  return readNotices(boundary < 0 ? branch : branch.slice(boundary + 1), sessionId);
}

function noticeRow(notice: SessionNotice): ChatMessage {
  return {
    role: 'assistant',
    content: notice.text,
    parts: [],
    startedAt: notice.at,
    finishedAt: notice.at,
    extension: {
      customType: 'label' in notice ? notice.label : 'Hook · ' + notice.event + ' · ' + notice.name,
    },
  };
}

export function withNotices(messages: ChatMessage[], notices: readonly SessionNotice[]) {
  if (!notices.length) return messages;
  const turns = new Map<string, { first: number; last: number }>();
  for (const [index, message] of messages.entries()) {
    if (!message.turnId) continue;
    const range = turns.get(message.turnId);
    if (range) range.last = index;
    else turns.set(message.turnId, { first: index, last: index });
  }
  const insertions = new Map<number, ChatMessage[]>();
  for (const notice of notices) {
    const hook = 'event' in notice ? notice : undefined;
    const range = hook?.turnId ? turns.get(hook.turnId) : undefined;
    const before =
      hook?.event === 'SessionStart' ||
      hook?.event === 'UserPromptSubmit' ||
      hook?.event === 'SubagentStart';
    let index: number;
    if (range) index = before ? range.first : range.last + 1;
    else {
      const next = messages.findIndex(
        (message) => message.startedAt !== undefined && message.startedAt > notice.at,
      );
      index = next < 0 ? messages.length : next;
    }
    const rows = insertions.get(index) ?? [];
    rows.push(noticeRow(notice));
    insertions.set(index, rows);
  }
  const result: ChatMessage[] = [];
  for (const [index, message] of messages.entries()) {
    const rows = insertions.get(index);
    if (rows) result.push(...rows);
    result.push(message);
  }
  result.push(...(insertions.get(messages.length) ?? []));
  return result;
}
