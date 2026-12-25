import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { branchOperations, type Operation } from '../../../context/journal/operations';
import { mergeTaskFacts, type TaskFacts } from '../../../tools/execution-facts';
import { selectSuggestions } from './selection';
import type { Observation } from './activity';
const maxHistory = 512;
const maxOperations = 2048;
const maxTasks = 256;
function cutAt(branch: readonly SessionEntry[]) {
  const end = branch.findLastIndex((item) => item.type === 'compaction');
  const summary = branch[end];
  if (summary?.type !== 'compaction') return;
  const cut = branch.findLastIndex((entry) => entry.id === summary.firstKeptEntryId);
  if (cut <= 0 || cut > end) return;
  let start = Math.max(0, cut - maxHistory);
  for (let i = end - 1; i >= start; i--) {
    const type = branch[i]?.type;
    if (type === 'branch_summary' || type === 'context_edit' || type === 'compaction') {
      if (i >= cut) return;
      start = i + 1;
      break;
    }
  }
  if (start >= cut) return;
  return { start, cut, partial: cut - start === maxHistory };
}
function operationOf(item: Operation): Observation {
  const nested = item.callOffset !== undefined;
  const path = item.args?.path;
  const outcome =
    item.status === 'unknown' || item.issue === 'incomplete_program'
      ? 'unfinished'
      : item.issue
        ? 'error'
        : item.status;
  return {
    name: item.tool,
    outcome,
    nested,
    ...(item.issue === 'incomplete_program' && { callsComplete: false }),
    ...(typeof path === 'string' && path.length <= 4096 && { path }),
    ...(item.facts?.command && { command: item.facts.command }),
    ...(nested ? { programRef: item.ref, callOffset: item.callOffset } : { outputRef: item.ref }),
  };
}
export function checkpointSuggestions(branch: readonly SessionEntry[], budget: number) {
  const range = cutAt(branch);
  if (!range || budget < 192) return;
  const operations: Observation[] = [];
  const tasks = new Map<string, TaskFacts>();
  let partial = range.partial;
  const observe = (task: TaskFacts) => {
    if (tasks.size >= maxTasks && !tasks.has(task.taskId)) {
      partial = true;
      return;
    }
    tasks.set(task.taskId, mergeTaskFacts(tasks.get(task.taskId), task));
  };
  for (const item of branchOperations(branch.slice(range.start, range.cut))) {
    if (operations.length >= maxOperations) {
      partial = true;
      break;
    }
    if (item.facts?.task) observe(item.facts.task);
    for (const task of item.facts?.taskPage ?? []) observe(task);
    operations.push(operationOf(item));
  }
  if (!operations.length) return;
  const heading = 'Historical checks at the checkpoint. Later results may supersede them:';
  const { lines } = selectSuggestions(
    { operations, tasks, partialHistory: partial },
    {
      source: 'compaction',
      maxBytes: budget - Buffer.byteLength(heading),
      maxItems: 3,
      references: true,
    },
  );
  if (!lines.length) return;
  return [heading, ...lines].join('\n');
}
