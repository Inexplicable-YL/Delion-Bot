import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { prefixSnapshot, segmentStart } from './request-prefix';
import { runtimeSnapshot } from './runtime-context';
import { packReminders, reminderParts, type ReminderMessage } from './system-reminder/batch';

type Chain = {
  indices: number[];
  bytes: number;
};

export function consolidateUpdates(
  messages: AgentMessage[],
  inputLimit: number,
  rewrittenAt?: AgentMessage,
) {
  const limit = Math.min(24576, Math.max(2048, Math.floor(inputLimit / 2)));
  const chains = new Map<string, Chain>();
  const changes = new Map<number, Map<string, ReminderMessage | undefined>>();
  const change = (index: number, type: string, replacement?: ReminderMessage) => {
    const parts = changes.get(index) ?? new Map<string, ReminderMessage | undefined>();
    parts.set(type, replacement);
    changes.set(index, parts);
  };
  const sections = new Set<string>();
  let rewrite = rewrittenAt ? messages.lastIndexOf(rewrittenAt) : -1;
  for (let index = segmentStart(messages); index < messages.length; index++) {
    const original = messages[index]!;
    if (original.role !== 'custom' || original.display) continue;
    for (const message of reminderParts(original)) {
      if (typeof message.content !== 'string') continue;
      const type = message.customType;
      const snapshot = prefixSnapshot(message) ?? runtimeSnapshot(message, sections);
      if (!snapshot) {
        chains.delete(type);
        continue;
      }
      let chain = chains.get(type);
      if (!chain) {
        if (!snapshot.full) continue;
        chain = { indices: [], bytes: 0 };
        chains.set(type, chain);
      }
      chain.indices.push(index);
      chain.bytes += Buffer.byteLength(message.content);
      if (chain.indices.length === 1 || chain.bytes <= limit) continue;
      const content = snapshot.render();
      const bytes = Buffer.byteLength(content);
      if (chain.bytes - bytes < limit) continue;
      for (const earlier of chain.indices) if (earlier !== index) change(earlier, type);
      if (content !== message.content || !snapshot.full)
        change(index, type, {
          ...message,
          content,
          details: { ...(message.details as object), full: true },
        });
      chain.bytes = bytes;
      chain.indices = [index];
      rewrite = Math.max(rewrite, index);
    }
  }
  if (!changes.size) return { messages, rewrittenAt };
  const output: AgentMessage[] = [];
  for (const [index, item] of messages.entries()) {
    const edits = changes.get(index);
    if (!edits || item.role !== 'custom') output.push(item);
    else {
      const remaining = reminderParts(item).flatMap((part) =>
        edits.has(part.customType) ? (edits.get(part.customType) ?? []) : part,
      );
      const next = packReminders(remaining);
      if (next) output.push(next);
    }
    if (index === rewrite) rewrittenAt = output.at(-1);
  }
  return { messages: output, rewrittenAt };
}
