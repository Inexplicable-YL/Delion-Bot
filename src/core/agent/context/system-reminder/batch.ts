import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import {
  escapeQuotedTags,
  isCompleteSystemReminderBlock,
  unwrapSystemReminder,
  wrapSystemReminderBlocks,
} from './blocks';

export type ReminderMessage = Extract<AgentMessage, { role: 'custom' }>;
export const reminderPrefix = 'nisyro-reminder-';
export const batchType = reminderPrefix + 'batch';
const batchRules = [
  { type: 'nisyro-background-tasks', render: standalone },
  { type: 'nisyro-hook-context', render: standalone },
  { type: 'nisyro-context', render: envelope },
  { prefix: reminderPrefix, render: envelope },
] as const;
const start = '<nisyro-context>\n';
const end = '\n</nisyro-context>';
const separator = '\n\n';
const layout = z.object({
  version: z.literal(1),
  parts: z
    .array(
      z.object({
        customType: z.string(),
        length: z.int().positive(),
        details: z.unknown().optional(),
      }),
    )
    .min(2),
});

function batchRenderer(type: string) {
  if (type === batchType) return;
  return batchRules.find((rule) =>
    'type' in rule
      ? type === rule.type
      : type.startsWith(rule.prefix) && type.length > rule.prefix.length,
  )?.render;
}

function standalone(block: string) {
  return wrapSystemReminderBlocks([block]);
}

export function envelope(block: string) {
  return start + wrapSystemReminderBlocks([escapeQuotedTags(block, ['nisyro-context'])]) + end;
}

function body(content: string) {
  const inner =
    content.startsWith(start) && content.endsWith(end)
      ? content.slice(start.length, -end.length)
      : content;
  return isCompleteSystemReminderBlock(inner) ? unwrapSystemReminder(inner) : undefined;
}

export function packReminders(parts: readonly ReminderMessage[]): ReminderMessage | undefined {
  if (parts.length < 2) return parts[0];
  const blocks: string[] = [];
  const types = new Set<string>();
  const entries = parts.map(({ customType, content, details }) => {
    if (!batchRenderer(customType))
      throw new Error(`Unsupported reminder batch type: ${customType}`);
    if (types.has(customType)) throw new Error(`Duplicate reminder batch type: ${customType}`);
    types.add(customType);
    const block = typeof content === 'string' && body(content);
    if (!block) throw new Error('Invalid reminder block');
    const escaped = escapeQuotedTags(block, ['nisyro-context']);
    blocks.push(escaped);
    return { customType, length: escaped.length, details };
  });
  return {
    role: 'custom',
    customType: batchType,
    content: start + wrapSystemReminderBlocks(blocks) + end,
    details: { version: 1, parts: entries },
    display: false,
    timestamp: parts[0]!.timestamp,
  };
}

export function reminderParts(message: ReminderMessage): ReminderMessage[] {
  if (message.customType !== batchType || message.display) return [message];
  if (typeof message.content !== 'string') return [];
  const text = body(message.content);
  const parsed = layout.safeParse(message.details);
  if (!text || !parsed.success) return [];
  const parts: ReminderMessage[] = [];
  const types = new Set<string>();
  let offset = 0;
  for (const { customType, length, details } of parsed.data.parts) {
    const render = batchRenderer(customType);
    if (!render || types.has(customType)) return [];
    types.add(customType);
    if (offset) {
      if (!text.startsWith(separator, offset)) return [];
      offset += separator.length;
    }
    const block = text.slice(offset, offset + length);
    if (!block || block !== block.trim()) return [];
    offset += length;
    parts.push({ ...message, customType, content: render(block), details });
  }
  return offset === text.length ? parts : [];
}

export function storedReminder(
  entry: Extract<SessionEntry, { type: 'custom_message' }>,
  type: string,
) {
  if (entry.display || (entry.customType !== batchType && entry.customType !== type)) return;
  return reminderParts({
    role: 'custom',
    customType: entry.customType,
    display: false,
    timestamp: Date.parse(entry.timestamp),
    content: entry.content,
    details: entry.details,
  }).find((part) => part.customType === type);
}

function distribute(total: number, weights: number[]) {
  let remaining = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => {
    const share = remaining ? Math.round((total * weight) / remaining) : 0;
    remaining -= weight;
    total -= share;
    return share;
  });
}

function contentBytes(message: ReminderMessage) {
  return Buffer.byteLength(
    typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''),
  );
}

export function reminderCosts(
  message: ReminderMessage,
  estimate?: (part: ReminderMessage) => number,
) {
  const parts = reminderParts(message);
  if (parts.length === 1)
    return [{ part: message, bytes: contentBytes(message), tokens: estimate?.(message) ?? 0 }];
  const bytes = distribute(contentBytes(message), parts.map(contentBytes));
  const tokens = estimate && distribute(estimate(message), parts.map(estimate));
  return parts.map((part, index) => ({ part, bytes: bytes[index]!, tokens: tokens?.[index] ?? 0 }));
}
