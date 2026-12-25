import { createHash } from 'node:crypto';
import { reminderCosts } from './batch';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

export interface ReminderEntryInfo {
  index: number;
  customType: string;
  fingerprint: string;
  bytes: number;
  timestamp?: number;
  visible: boolean;
  hasDetails: boolean;
}

export interface ReminderWindowState {
  customType: string;
  start: number;
  present: boolean;
  count: number;
  duplicates: number;
  activeFingerprint?: string;
  latest?: ReminderEntryInfo;
  fingerprints: string[];
  bytes: number;
}

export interface ReminderLedgerSummary {
  activeTypes: number;
  activeReminders: number;
  duplicates: number;
  bytes: number;
  types: string[];
}

function reminderText(message: Extract<AgentMessage, { role: 'custom' }>) {
  return typeof message.content === 'string'
    ? message.content
    : JSON.stringify(message.content ?? null);
}

export function reminderFingerprint(customType: string, content: unknown) {
  const text =
    typeof content === 'string' ? content : content === undefined ? '' : JSON.stringify(content);
  return createHash('sha256')
    .update(JSON.stringify([customType, text]))
    .digest('base64');
}

export function reminderEntryInfo(message: AgentMessage): ReminderEntryInfo | undefined {
  if (message.role !== 'custom' || typeof message.customType !== 'string') return undefined;
  const text = reminderText(message);
  return {
    index: -1,
    customType: message.customType,
    fingerprint: reminderFingerprint(message.customType, text),
    bytes: Buffer.byteLength(text),
    ...(typeof message.timestamp === 'number' && { timestamp: message.timestamp }),
    visible: message.display === true,
    hasDetails: message.details !== undefined,
  };
}

export function reminderSegmentStart(messages: readonly AgentMessage[]) {
  return (
    messages.findLastIndex(
      (message) => message.role === 'compactionSummary' || message.role === 'branchSummary',
    ) + 1
  );
}

export function windowReminderEntries(
  messages: readonly AgentMessage[],
  customType?: string,
): ReminderEntryInfo[] {
  const start = reminderSegmentStart(messages);
  const entries: ReminderEntryInfo[] = [];
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'custom') continue;
    for (const { part, bytes } of reminderCosts(message)) {
      if (customType !== undefined && part.customType !== customType) continue;
      const info = reminderEntryInfo(part);
      if (info) entries.push({ ...info, index, bytes });
    }
  }
  return entries;
}

function windowState(
  customType: string,
  start: number,
  entries: readonly ReminderEntryInfo[],
): ReminderWindowState {
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (seen.has(entry.fingerprint)) duplicates++;
    seen.add(entry.fingerprint);
    fingerprints.push(entry.fingerprint);
    bytes += entry.bytes;
  }
  const latest = entries.at(-1);
  return {
    customType,
    start,
    present: entries.length > 0,
    count: entries.length,
    duplicates,
    ...(latest && { activeFingerprint: latest.fingerprint, latest }),
    fingerprints,
    bytes,
  };
}

export function reminderWindowState(
  messages: readonly AgentMessage[],
  customType: string,
): ReminderWindowState {
  const start = reminderSegmentStart(messages);
  const entries = windowReminderEntries(messages, customType);
  return windowState(customType, start, entries);
}

export function reminderLedger(
  messages: readonly AgentMessage[],
): Record<string, ReminderWindowState> {
  const start = reminderSegmentStart(messages);
  const grouped = new Map<string, ReminderEntryInfo[]>();
  for (const entry of windowReminderEntries(messages)) {
    const list = grouped.get(entry.customType) ?? [];
    list.push(entry);
    grouped.set(entry.customType, list);
  }
  const ledger: Record<string, ReminderWindowState> = {};
  for (const [customType, entries] of grouped)
    ledger[customType] = windowState(customType, start, entries);
  return ledger;
}

export function reminderLedgerSummary(messages: readonly AgentMessage[]): ReminderLedgerSummary {
  const ledger = reminderLedger(messages);
  const states = Object.values(ledger);
  return {
    activeTypes: states.length,
    activeReminders: states.reduce((sum, state) => sum + state.count, 0),
    duplicates: states.reduce((sum, state) => sum + state.duplicates, 0),
    bytes: states.reduce((sum, state) => sum + state.bytes, 0),
    types: Object.keys(ledger).sort(),
  };
}
