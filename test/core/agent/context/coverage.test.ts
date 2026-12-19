import { expect, it } from 'vitest';
import { readCoverage } from '../../../../src/core/agent/context/reads/coverage';
import type { Operation } from '../../../../src/core/agent/context/journal/operations';

it('aggregates read gaps and overlap separately on each side of a file update', () => {
  const read = (start: number): Operation => ({
    tool: 'read',
    id: String(start),
    timestamp: start,
    status: 'ok',
    args: { path: 'a', offset: start },
    result: {
      role: 'toolResult',
      toolCallId: String(start),
      toolName: 'read',
      content: [{ type: 'text', text: 'a\nb\nc\n' }],
      isError: false,
      timestamp: start,
    },
  });
  const report = readCoverage([
    read(1),
    read(3),
    read(8),
    { tool: 'edit', id: '9', timestamp: 9, status: 'ok', args: { path: 'a' } },
    read(10),
  ]);
  expect(report[0]?.data).toMatchObject({
    laterChange: true,
    observed: 8,
    repeated: 1,
    gaps: [{ start: 6, end: 8 }],
  });
  expect(report[1]?.data).toMatchObject({
    observed: 3,
    repeated: 0,
    gaps: [{ start: 1, end: 10 }],
  });
});
