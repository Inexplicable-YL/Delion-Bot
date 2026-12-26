import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { messageStamp } from './source';
interface Segment {
  start: number;
  end: number;
  users: number;
  calls: number;
  results: number;
  unmatched: number;
  failed: number;
  source: string;
  preview: boolean;
}
export interface CompactionCoverage {
  version: 1;
  messages: number;
  history: number;
  segments: Segment[];
  unresolved: number;
  ambiguous: number;
  unpaired: number;
}
export class SummaryCoverage {
  private readonly segments: Segment[] = [];
  private readonly calls = new Map<string, string>();
  private readonly seen = new Set<string>();
  private ambiguous = 0;
  private unpaired = 0;
  private offset = 0;
  private readonly source: string;
  constructor(
    private readonly input: readonly AgentMessage[],
    private readonly history: number,
  ) {
    if (!Number.isSafeInteger(history) || history < 0 || history > input.length)
      throw Error('Invalid history boundary');
    this.source = messageStamp(input);
  }
  append(messages: readonly AgentMessage[], preview: boolean) {
    const start = this.offset;
    const end = start + messages.length;
    if (!messages.length || end > this.input.length) throw Error('Invalid summary segment length');
    if (start < this.history && end > this.history)
      throw Error('Summary segment crosses history boundary');
    const source = messageStamp(messages);
    if (source !== messageStamp(this.input.slice(start, end)))
      throw Error('Summary source changed during generation');
    const record: Segment = {
      start,
      end,
      users: 0,
      calls: 0,
      results: 0,
      failed: 0,
      unmatched: 0,
      preview,
      source,
    };
    for (const message of messages) {
      switch (message.role) {
        case 'user':
          record.users++;
          break;
        case 'assistant':
          for (const block of message.content) {
            if (block.type !== 'toolCall') continue;
            record.calls++;
            if (this.seen.has(block.id)) this.ambiguous++;
            this.seen.add(block.id);
            this.calls.set(block.id, block.name);
          }
          break;
        case 'toolResult':
          record.results++;
          if (message.isError) record.failed++;
          if (this.calls.get(message.toolCallId) === message.toolName)
            this.calls.delete(message.toolCallId);
          else {
            this.unpaired++;
            record.unmatched++;
          }
          break;
      }
    }
    this.offset = end;
    this.segments.push(record);
  }
  finish(): CompactionCoverage {
    if (this.offset !== this.input.length || this.source !== messageStamp(this.input))
      throw Error('Incomplete or obsolete summary coverage');
    return {
      version: 1,
      messages: this.input.length,
      history: this.history,
      segments: this.segments.map((segment) => ({ ...segment })),
      unresolved: this.calls.size,
      ambiguous: this.ambiguous,
      unpaired: this.unpaired,
    };
  }
}
