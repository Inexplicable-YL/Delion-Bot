import { TASK_NOTICE } from '../tools/execution-facts';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { splitMeta } from '../session/message-input';

export function earlierActivity(
  branch: readonly SessionEntry[],
  previous: Extract<SessionEntry, { type: 'compaction' }>,
  messages: readonly AgentMessage[],
) {
  const cut = branch.findLastIndex((entry) => entry.id === previous.firstKeptEntryId);
  if (cut <= 0) return [];
  let activeTurn: string | undefined;
  for (const message of messages) {
    if (message.role === 'branchSummary' || message.role === 'compactionSummary') return [];
    if (message.role !== 'user') continue;
    const turn = turnId(message);
    if (!turn || (activeTurn && turn !== activeTurn)) return [];
    activeTurn = turn;
  }
  for (let index = branch.length - 1; index >= cut; index--) {
    const entry = branch[index]!;
    if (entry.type === 'context_edit' || entry.type === 'branch_summary') return [];
  }
  const retained: AgentMessage[] = [];
  for (let index = cut - 1; index >= 0 && retained.length < 512; index--) {
    const entry = branch[index]!;
    if (entry.type === 'context_edit' || entry.type === 'branch_summary') break;
    if (entry.type === 'custom_message' && entry.customType === TASK_NOTICE) {
      retained.push({
        role: 'custom',
        customType: TASK_NOTICE,
        details: entry.details,
        content: '',
        display: false,
        timestamp: Date.parse(entry.timestamp),
      });
      continue;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'user') {
      if (activeTurn && activeTurn !== turnId(message)) return [];
      return retained.reverse();
    }
    if (message.role === 'assistant' || message.role === 'toolResult') retained.push(message);
  }
  return activeTurn ? [] : retained.reverse();
}

function turnId(message: Extract<AgentMessage, { role: 'user' }>) {
  const text =
    typeof message.content === 'string'
      ? message.content
      : message.content.find((block) => block.type === 'text')?.text;
  return splitMeta(text ?? '').meta.turnId;
}

type Priority = 'observation' | 'change' | 'failure' | 'unknown';
const rank = { observation: 0, change: 1, failure: 2, unknown: 3 };
type RecordItem = { text: string; priority: Priority; order: number; turn: number };

export class ActivityRecords {
  private readonly turns: Map<string, RecordItem>[] = [new Map()];
  private order = 0;
  private turn = 0;

  beginTurn() {
    this.turn++;
    this.turns.push(new Map());
    if (this.turns.length > 6) this.turns.shift();
  }

  add(text: string, priority: Priority = 'observation', key = text) {
    const current = this.turns.at(-1)!;
    if (key !== text) for (const turn of this.turns) turn.delete(key);
    else current.delete(key);
    current.set(key, { text, priority, order: this.order++, turn: this.turn });
    if (current.size <= 8) return;
    let least = current.keys().next().value!;
    for (const [id, item] of current) {
      if (rank[item.priority] < rank[current.get(least)!.priority]) least = id;
    }
    current.delete(least);
  }

  render(budget: number) {
    const candidates = this.turns.flatMap((turn) => [...turn.values()]);
    candidates.sort(
      (a, b) => b.turn - a.turn || rank[b.priority] - rank[a.priority] || b.order - a.order,
    );
    const selected: RecordItem[] = [];
    for (const item of candidates) {
      const cost = Buffer.byteLength(item.text) + (selected.length ? 1 : 0);
      if (cost > budget) continue;
      budget -= cost;
      selected.push(item);
    }
    return selected
      .sort((a, b) => a.order - b.order)
      .map((item) => item.text)
      .join('\n');
  }
}
