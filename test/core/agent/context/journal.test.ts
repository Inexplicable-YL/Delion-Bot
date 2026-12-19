import { expect, it } from 'vitest';
import { attemptGroups, attemptSummary } from '../../../../src/core/agent/context/journal/attempts';
import {
  diagnosticHistory,
  diagnosticRecord,
} from '../../../../src/core/agent/context/journal/diagnostic-history';
import type { Operation } from '../../../../src/core/agent/context/journal/operations';

function check(id: number, text: string, failed = true): Operation {
  return {
    id: String(id),
    ref: String(id),
    timestamp: id,
    tool: 'command',
    args: { command: 'check --secret hidden' },
    issue: failed ? 'nonzero_exit' : undefined,
    status: 'ok',
    result: {
      role: 'toolResult',
      toolName: 'command',
      toolCallId: String(id),
      timestamp: id,
      isError: false,
      content: [{ type: 'text', text }],
    },
  };
}

it('connects repeated diagnostics to saved evidence without treating a later pass as a failure', () => {
  const first = check(1, 'src/main.ts(3,2): error TS1234: missing');
  const second = check(2, 'src/main.ts(7,2): error TS1234: missing');
  const pass = check(3, 'success', false);
  const operations = [first, second, pass];
  const groups = diagnosticHistory(operations);
  expect([...groups.groups].map(diagnosticRecord)).toMatchObject([
    { reports: 2, ref: '2', source: { line: 7 }, first: { ref: '1' } },
  ]);
  const report = attemptGroups(operations).map(attemptSummary);
  expect(report).toMatchObject([
    {
      attempts: 3,
      failures: 2,
      consecutiveIssues: 0,
      latest: { ref: '3' },
      lastIssue: { ref: '2' },
    },
  ]);
  expect(JSON.stringify(report)).not.toContain('hidden');
});
