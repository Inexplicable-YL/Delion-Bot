import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { savedCheckpoint } from '../checkpoint-history';
import { resultRef } from '../result-ref';
import { shortLabel } from '../text-navigation';
import { branchOperations, userTurn } from './operations';
import { fileOperation } from './files';

const details = z.object({
  trim: z.object({ requestTurn: z.string().optional() }).optional(),
  readFiles: z.array(z.string()).optional(),
  modifiedFiles: z.array(z.string()).optional(),
});

type Range = { start: number; end: number };

function* checkpoints(branch: readonly SessionEntry[]) {
  const cuts = new Map<string, number>();
  for (const entry of branch) if (entry.type === 'compaction') cuts.set(entry.firstKeptEntryId, -1);
  let start = 0;
  for (const [index, entry] of branch.entries()) {
    if (cuts.has(entry.id)) cuts.set(entry.id, index);
    const saved = savedCheckpoint(entry);
    if (!saved) continue;
    const ref = resultRef(saved);
    const record = { entry, ref, index, saved };
    if (entry.type !== 'compaction') {
      yield { ...record, range: undefined };
      continue;
    }
    const end = cuts.get(entry.firstKeptEntryId)!;
    const range = start >= 0 && end >= start ? { start, end } : undefined;
    yield { ...record, range };
    start = end;
  }
}

function entriesInRange(
  branch: readonly SessionEntry[],
  range: Range,
  edited: ReadonlySet<string>,
) {
  const entries = branch.slice(range.start, range.end);
  if (!edited.size) return entries;
  return entries.filter((entry) => !edited.has(entry.id));
}

function editedEntries(branch: readonly SessionEntry[]) {
  const edited = new Set<string>();
  for (const entry of branch) if (entry.type === 'context_edit') edited.add(entry.targetId);
  return edited;
}

export function checkpointScope(branch: readonly SessionEntry[], ref: string) {
  for (const item of checkpoints(branch)) {
    if (item.ref !== ref) continue;
    if (!item.range) throw new Error('Select a compaction with an available covered range.');
    return entriesInRange(branch, item.range, editedEntries(branch));
  }
  throw new Error('Unknown compaction reference. List history checkpoints on this branch.');
}

function rangeSummary(entries: readonly SessionEntry[]) {
  let users = 0;
  let replies = 0;
  let firstTurn: string | undefined;
  let lastTurn: string | undefined;
  let results = 0;
  let issues = 0;
  let changes = 0;
  let latestIssue: string | undefined;
  let latestChange: string | undefined;
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const { message } = entry;
    if (message.role === 'user') {
      users++;
      const turn = userTurn(message);
      if (turn) {
        firstTurn ??= turn;
        lastTurn = turn;
      }
    } else if (message.role === 'assistant' && message.stopReason === 'stop') replies++;
    else if (message.role === 'toolResult') results++;
  }
  for (const item of branchOperations(entries)) {
    if (item.issue) {
      issues++;
      if (item.ref) latestIssue = item.ref;
    }
    if (fileOperation(item)?.change) {
      changes++;
      if (item.ref) latestChange = item.ref;
    }
  }
  return {
    users,
    replies,
    results,
    issues,
    changes,
    ...(firstTurn && { firstTurn: shortLabel(firstTurn, 128) }),
    ...(lastTurn && { lastTurn: shortLabel(lastTurn, 128) }),
    ...(latestIssue && { latestIssue }),
    ...(latestChange && { latestChange }),
  };
}

export function* checkpointHistory(branch: readonly SessionEntry[]) {
  const edited = editedEntries(branch);
  for (const { entry, range, saved, ref, index } of checkpoints(branch)) {
    if (edited.has(entry.id)) continue;
    const base = { key: entry.id, tool: 'checkpoint', timestamp: saved.timestamp };
    const data = { ref, kind: saved.details.checkpointKind, length: saved.content[0]!.text.length };
    if (entry.type !== 'compaction') {
      yield { ...base, data };
      continue;
    }
    const stored = details.safeParse(entry.details).data;
    const covered = range ? rangeSummary(entriesInRange(branch, range, edited)) : undefined;
    const turn = stored?.trim?.requestTurn;
    yield {
      ...base,
      ...(covered?.issues && { issue: 'recorded_issues' }),
      data: {
        ...data,
        tokensBefore: entry.tokensBefore,
        ...(stored?.trim && { localTrim: true }),
        ...(turn && { requestTurn: shortLabel(turn, 128) }),
        ...(stored?.readFiles && { readFiles: stored.readFiles.length }),
        ...(stored?.modifiedFiles && { modifiedFiles: stored.modifiedFiles.length }),
        ...(entry.usage && { summaryTokens: entry.usage.output }),
        ...(range ? { covered, retainedEntries: index - range.end } : { rangeUnavailable: true }),
      },
    };
  }
}
