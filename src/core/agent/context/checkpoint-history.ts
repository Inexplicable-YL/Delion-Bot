import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';

type CheckpointKind = 'compaction' | 'branch' | 'activity';

export function checkpointRecord(kind: CheckpointKind, timestamp: number, text: string) {
  return {
    role: 'toolResult' as const,
    toolName: 'checkpoint',
    toolCallId: kind + '-' + createHash('sha256').update(text).digest('hex'),
    timestamp,
    isError: false,
    content: [{ type: 'text' as const, text }],
    details: { checkpointKind: kind },
  };
}

export function savedCheckpoint(entry: SessionEntry) {
  if (entry.type === 'branch_summary' || entry.type === 'compaction')
    return checkpointRecord(
      entry.type === 'compaction' ? 'compaction' : 'branch',
      Date.parse(entry.timestamp),
      entry.summary,
    );
  if (
    entry.type === 'custom_message' &&
    entry.customType === 'nisyro-checkpoint' &&
    typeof entry.content === 'string'
  )
    return checkpointRecord('activity', Date.parse(entry.timestamp), entry.content);
}

export function visibleCheckpoint(message: AgentMessage) {
  if (message.role === 'compactionSummary' || message.role === 'branchSummary')
    return {
      kind: message.role === 'compactionSummary' ? ('compaction' as const) : ('branch' as const),
      text: message.summary,
    };
  if (
    message.role === 'custom' &&
    message.customType === 'nisyro-checkpoint' &&
    typeof message.content === 'string'
  )
    return { kind: 'activity' as const, text: message.content };
}
