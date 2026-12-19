import { createHash } from 'node:crypto';
import type { Operation } from './operations';
import { accessAddress, fileOperation } from './files';
import { outputSize, resourceLabels } from './resources';
import { shortLabel } from '../text-navigation';

interface AttemptGroup {
  first: Operation;
  latest: Operation;
  previous?: Operation;
  latestIssue?: Operation;
  latestSuccess?: Operation;
  attempts: number;
  failures: number;
  unfinished: number;
  consecutiveIssues: number;
  repeatedOutputs: number;
  textBytes: number;
  lastDigest?: string;
  changes: number;
}

function digest(item: Operation) {
  const blocks = item.result?.content;
  if (!blocks?.length) return;
  const hash = createHash('sha256');
  for (const block of blocks) {
    if (block.type !== 'text') return;
    hash.update(String(block.text.length)).update(':').update(block.text);
  }
  return hash.digest('hex');
}

function key(item: Operation) {
  if (!item.args || item.tool === 'recall_output') return;
  return createHash('sha256')
    .update(item.tool)
    .update('\0')
    .update(JSON.stringify(item.args))
    .digest('hex');
}

export function attemptGroups(operations: Iterable<Operation>) {
  const groups = new Map<string, AttemptGroup>();
  let changes = 0;
  for (const item of operations) {
    if (!item.issue && fileOperation(item)?.change) changes++;
    const id = key(item);
    if (!id) continue;
    const previous = groups.get(id);
    const group: AttemptGroup = previous ?? {
      first: item,
      latest: item,
      attempts: 0,
      failures: 0,
      unfinished: 0,
      consecutiveIssues: 0,
      repeatedOutputs: 0,
      textBytes: 0,
      changes,
    };
    if (previous) group.previous = previous.latest;
    group.attempts++;
    group.latest = item;
    if (item.issue || item.status !== 'ok') {
      group.latestIssue = item;
      group.consecutiveIssues++;
      if (
        item.status === 'unknown' ||
        item.status === 'unfinished' ||
        item.issue === 'incomplete_program'
      )
        group.unfinished++;
      else group.failures++;
    } else {
      group.consecutiveIssues = 0;
      group.latestSuccess = item;
    }
    const current = digest(item);
    if (current && group.lastDigest === current) group.repeatedOutputs++;
    group.lastDigest = current;
    group.textBytes += outputSize(item)?.textBytes ?? 0;
    groups.delete(id);
    groups.set(id, group);
  }
  for (const group of groups.values()) group.changes = changes - group.changes;
  return [...groups.values()].filter((group) => group.attempts > 1);
}

function outcome(item: Operation) {
  return {
    timestamp: item.timestamp,
    ...accessAddress(item),
    status: item.status,
    issue: item.issue,
    ...(item.facts?.command?.exitCode !== undefined && { exitCode: item.facts.command.exitCode }),
  };
}

export function attemptSummary(group: AttemptGroup) {
  const file = fileOperation(group.latest);
  const previous = group.previous;
  const comparable =
    previous?.ref &&
    group.latest.ref &&
    previous.callOffset === undefined &&
    group.latest.callOffset === undefined;
  return {
    ...resourceLabels(group.latest),
    ...(file && { path: shortLabel(file.path, 240) }),
    attempts: group.attempts,
    failures: group.failures,
    unfinished: group.unfinished,
    consecutiveIssues: group.consecutiveIssues,
    recordedFileChangesSinceFirst: group.changes,
    repeatedOutputs: group.repeatedOutputs,
    textBytes: group.textBytes,
    first: outcome(group.first),
    latest: outcome(group.latest),
    ...(comparable && { compareTo: previous.ref }),
    ...(group.latestIssue &&
      group.latestIssue !== group.latest && { lastIssue: outcome(group.latestIssue) }),
    ...(group.latestSuccess &&
      group.latestSuccess !== group.latest && { lastSuccess: outcome(group.latestSuccess) }),
  };
}
