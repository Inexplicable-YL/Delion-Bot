import { createHash } from 'node:crypto';
import type { Operation } from './operations';
import { fileOperation, accessAddress } from './files';

export type CheckKind =
  'test' | 'build' | 'typecheck' | 'lint' | 'format' | 'diff' | 'status' | 'other';

function classify(command: string): CheckKind {
  if (/\b(?:typecheck|tsc|vue-tsc|mypy|pyright|type-check|check:types)\b/i.test(command))
    return 'typecheck';
  if (
    /\b(?:test|vitest|jest|pytest|unittest|mocha|playwright|ctest|gradlew test|cargo nextest)\b/i.test(
      command,
    )
  )
    return 'test';
  if (/\b(?:eslint|oxlint|lint|ruff|golangci-lint|clippy|pylint|stylelint)\b/i.test(command))
    return 'lint';
  if (/\b(?:prettier|gofmt|rustfmt|format|fmt|black)\b/i.test(command)) return 'format';
  if (/\b(?:build|make|ninja|compile|msbuild|xcodebuild)\b/i.test(command)) return 'build';
  if (/\bgit\s+diff\b/i.test(command)) return 'diff';
  if (/\bgit\s+status\b/i.test(command)) return 'status';
  return 'other';
}

export interface Check {
  item: Operation;
  kind: CheckKind;
  execution: 'failed' | 'returned' | 'started' | 'exit_zero' | 'unknown';
  group?: string;
  changesSince: number;
  previous?: Operation;
  attempts: number;
  afterFailure?: boolean;
}

export function executionHistory(operations: Iterable<Operation>) {
  const latest = new Map<string, Check>();
  const records: Check[] = [];
  let changes = 0;
  for (const item of operations) {
    if (item.tool !== 'command') {
      if (!item.issue && fileOperation(item)?.change) changes++;
      continue;
    }
    const facts = item.facts?.command;
    const body = item.args?.command;
    const command = typeof body === 'string' ? body : undefined;
    const key = command
      ? createHash('sha256').update(JSON.stringify(item.args)).digest('hex')
      : undefined;
    const previous = key ? latest.get(key) : undefined;
    const execution =
      item.status === 'unknown' || item.status === 'unfinished'
        ? 'unknown'
        : item.issue
          ? 'failed'
          : facts?.taskId
            ? 'started'
            : facts?.exitCode === 0
              ? 'exit_zero'
              : 'returned';
    const check: Check = {
      item,
      kind: command ? classify(command) : 'other',
      execution,
      changesSince: changes,
      attempts: (previous?.attempts ?? 0) + 1,
      ...(key && { group: key.slice(0, 12) }),
      ...(previous && {
        previous: previous.item,
        afterFailure: previous.execution === 'failed',
      }),
    };
    records.push(check);
    if (key) latest.set(key, check);
  }
  for (const record of records) record.changesSince = changes - record.changesSince;
  return records;
}

export function checkSummary(check: Check) {
  const { item, execution, kind, group, changesSince, previous, attempts, afterFailure } = check;
  const command = item.facts?.command;
  return {
    kind,
    execution,
    group,
    attempts,
    ...accessAddress(item),
    fileChangesSince: changesSince,
    ...(command?.exitCode !== undefined && { exitCode: command.exitCode }),
    ...(command?.taskId && { taskId: command.taskId }),
    ...(command?.timedOut && { timedOut: true }),
    ...(previous && {
      previous: accessAddress(previous),
      afterFailure,
    }),
  };
}
