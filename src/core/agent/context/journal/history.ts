import { createHash } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { checkpointHistory, checkpointScope } from './checkpoints';
import { attemptGroups, attemptSummary } from './attempts';
import { diagnosticHistory, diagnosticRecord } from './diagnostic-history';
import { readCoverage } from '../reads/coverage';
import { branchOperations, type Operation } from './operations';
import { accessAddress, accessSummary, fileAccess, fileOperation, fileStats } from './files';
import { checkSummary, executionHistory } from './verification';
import { taskHistory, taskSummary } from './tasks';
import { outputSize, resourceLabels, skillRead } from './resources';
import { turnUsage, usageRow } from './usage';
import { encodedSize, shortLabel } from '../text-navigation';

export const historyKinds = [
  'activity',
  'checkpoints',
  'changes',
  'paths',
  'coverage',
  'attempts',
  'diagnostics',
  'checks',
  'tasks',
  'skills',
  'resources',
  'artifacts',
  'usage',
] as const;
type Kind = (typeof historyKinds)[number];

export interface HistoryRequest {
  history?: Kind;
  ref?: string;
  before?: string;
  query?: string;
  limit?: number;
  tool?: string;
  issuesOnly?: boolean;
}

interface HistoryItem {
  key: string;
  timestamp: number;
  turn?: string;
  tool?: string;
  issue?: string;
  data: object;
}

function activity(item: Operation) {
  const file = fileOperation(item);
  const resource = resourceLabels(item);
  return {
    status: item.status,
    ...accessAddress(item),
    ...outputSize(item),
    ...(file && {
      path: shortLabel(file.path, 320),
      ...file.selection,
      ...fileStats(item),
    }),
    ...resource,
    ...(item.facts?.command && { command: item.facts.command }),
    ...(item.facts?.task && { task: item.facts.task }),
  };
}

function record(item: Operation, data: object): HistoryItem {
  return {
    key: item.id,
    timestamp: item.timestamp,
    turn: item.turn,
    tool: item.tool,
    issue: item.issue,
    data,
  };
}

function* rows(branch: readonly SessionEntry[], kind: Kind): Generator<HistoryItem> {
  if (kind === 'checkpoints') {
    yield* checkpointHistory(branch);
    return;
  }
  const operations = branchOperations(branch);
  if (kind === 'usage') {
    for (const group of turnUsage(branch)) {
      yield {
        key: group.id,
        timestamp: group.timestamp,
        turn: group.turn,
        data: usageRow(group),
        ...(group.errors && { issue: 'request_errors' }),
      };
    }
    return;
  }
  if (kind === 'checks') {
    for (const check of executionHistory(operations)) yield record(check.item, checkSummary(check));
    return;
  }
  if (kind === 'tasks') {
    for (const [id, state] of taskHistory(operations)) {
      const row = record(state.latest, taskSummary(state));
      row.key += ':' + id;
      if (state.facts.status === 'failed' || state.facts.status === 'stopped')
        row.issue = state.facts.status;
      yield row;
    }
    return;
  }
  if (kind === 'attempts') {
    for (const group of attemptGroups(operations)) {
      const row = record(group.latest, attemptSummary(group));
      if (group.latestIssue) row.issue = group.latestIssue.issue;
      yield row;
    }
    return;
  }
  if (kind === 'diagnostics') {
    const { groups, evicted } = diagnosticHistory(operations);
    for (const group of groups) {
      const row = record(group.latest.item, {
        ...diagnosticRecord(group),
        ...(evicted && { olderGroupsOmitted: true }),
      });
      row.key += ':' + group.latest.diagnostic.offset;
      yield row;
    }
    return;
  }
  if (kind === 'coverage') {
    for (const group of readCoverage(operations)) yield record(group.item, group.data);
    return;
  }
  if (kind === 'paths') {
    for (const [path, entry] of fileAccess(operations)) {
      const row = record(entry.last, accessSummary(path, entry));
      if (entry.issue) row.issue = entry.issue.issue;
      yield row;
    }
    return;
  }
  for (const item of operations) {
    if (item.tool === 'recall_output') continue;
    switch (kind) {
      case 'changes':
        if (fileOperation(item)?.change) yield record(item, activity(item));
        break;
      case 'skills': {
        const skill = skillRead(item);
        if (skill) yield record(item, { ...skill, status: item.status, ...accessAddress(item) });
        break;
      }
      case 'resources':
        if (resourceLabels(item)) yield record(item, activity(item));
        break;
      case 'artifacts':
        for (const [offset, file] of (item.files ?? []).entries()) {
          const row = record(item, {
            ...accessAddress(item),
            artifactOffset: offset,
            kind: file.kind,
            bytes: file.bytes,
            tool: file.tool ?? item.tool,
            path: shortLabel(file.path, 384),
          });
          row.key += ':' + offset;
          yield row;
        }
        break;
      case 'activity':
        yield record(item, activity(item));
        break;
    }
  }
}

function cursor(kind: Kind, key: string) {
  return createHash('sha256')
    .update(kind + '\0' + key)
    .digest('hex')
    .slice(0, 20);
}

const guidance: Record<Kind, string> = {
  checkpoints:
    'Use ref alone for the saved summary. With other history views, a compaction ref selects newly covered records. Counts exclude earlier compacted ranges. Changes include only recorded file operations.',
  activity:
    'Historical calls, newest first. Child refs point to their parent program. Verify current state.',
  changes:
    'Recorded file operations only. Shell and connector side effects may be absent. Check status before retrying.',
  attempts:
    'Repeated calls with identical recorded arguments. Issues include earlier attempts. Effects may differ. Compare saved outputs before retrying.',
  diagnostics:
    'Heuristic groups of command, task and program diagnostics. Inspect ref at offset. Later runs may supersede these observations.',
  coverage:
    'Observed raw read ranges by path, end exclusive. Lines start at 1, bytes at 0. Split at recorded file writes. Gaps precede the last observed range. Verify live contents.',
  paths:
    'Grouped by recorded path. Counts are observations, not filesystem state. Reads may be partial.',
  checks:
    'Command categories are heuristic. A zero exit does not prove coverage. File change counts exclude shell effects.',
  tasks: 'Last recorded task states. Use task_list for live status.',
  skills: 'Recorded skill reads. Check enabled instructions with read_skill before reuse.',
  resources: 'Historical discoveries and calls. Check current availability and permissions.',
  artifacts:
    'Historical file metadata only. Use ref with artifactOffset to recover the full record.',
  usage:
    'Reported token totals by turn and model segment. Prompt includes cache reads and writes. Unmeasured requests are excluded.',
};

export function historyPage(
  branch: readonly SessionEntry[],
  request: HistoryRequest,
  window: number,
) {
  const { history: kind, before, limit = 20, issuesOnly, tool, query } = request;
  if (!kind) throw new Error('Select a history kind.');
  if (request.ref && kind === 'checkpoints') throw new Error('List checkpoints without a ref.');
  const scope = request.ref ? checkpointScope(branch, request.ref) : branch;
  const header = {
    history: kind,
    hint: guidance[kind],
    ...(request.ref && { checkpoint: request.ref }),
  };
  const budget = Math.min(16384, Math.max(2048, Math.floor(window / 2)));
  const needle = query?.normalize('NFKC').toLowerCase();
  const selected: { key: string; value: object; cost: number }[] = [];
  let remaining = budget - encodedSize(header) - 96;
  let hasOlder = false;
  let found = !before;
  for (const row of rows(scope, kind)) {
    if (before && cursor(kind, row.key) === before) {
      found = true;
      break;
    }
    if (issuesOnly && !row.issue) continue;
    if (tool && row.tool !== tool) continue;
    const value = {
      timestamp: row.timestamp,
      ...(row.turn && { turnId: shortLabel(row.turn, 128) }),
      ...(row.tool && { tool: shortLabel(row.tool, 128) }),
      ...(row.issue && { issue: row.issue }),
      ...row.data,
    };
    const json = JSON.stringify(value);
    if (needle && !json.normalize('NFKC').toLowerCase().includes(needle)) continue;
    const cost = Buffer.byteLength(json) + 1;
    if (cost > budget - encodedSize(header) - 96)
      throw new Error('History row exceeds the page budget.');
    while (selected.length && (selected.length >= limit || cost > remaining)) {
      remaining += selected.shift()!.cost;
      hasOlder = true;
    }
    selected.push({ key: row.key, value, cost });
    remaining -= cost;
  }
  if (!found) throw new Error('History cursor no longer available. Restart from the latest page.');
  const page = {
    ...header,
    items: selected.reverse().map((row) => row.value),
    ...(hasOlder && { before: cursor(kind, selected.at(-1)!.key) }),
  };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(page) }],
    details: { indexPage: true, ...(hasOlder && { truncated: true }) },
  };
}
