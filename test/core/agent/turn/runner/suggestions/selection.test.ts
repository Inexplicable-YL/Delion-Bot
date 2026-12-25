import { expect, it } from 'vitest';
import { selectSuggestions } from '../../../../../../src/core/agent/turn/runner/suggestions/selection';
const options = { source: 'round' as const, maxBytes: 256, maxItems: 2, references: true };
it('prioritizes unfinished effects over validation and never projects private argument text', () => {
  const selection = selectSuggestions(
    {
      tasks: new Map(),
      operations: [
        { name: 'write', path: 'private', outcome: 'ok' },
        {
          name: 'run_code',
          outcome: 'unfinished',
          callsComplete: false,
          outputRef: 'do not reveal this',
        },
        { name: 'command', outcome: 'error', nested: true },
      ],
    },
    options,
  );
  expect(selection.selected.map((item) => item.reason)).toEqual([
    'partial_program',
    'nested_failure',
  ]);
  expect(selection.lines.join('\n')).not.toMatch(/private|reveal/);
  expect(selection.bytes).toBeLessThanOrEqual(options.maxBytes);
});
it('discards obsolete inspection failures and fits complete recommendations into narrow budgets', () => {
  const selection = selectSuggestions(
    {
      tasks: new Map(),
      operations: [
        { name: 'read', path: 'a', outcome: 'error' },
        { name: 'read', path: 'a', outcome: 'ok' },
        { name: 'write', path: 'b', outcome: 'ok' },
      ],
    },
    options,
  );
  expect(selection.selected.map((item) => item.reason)).toEqual(['changes_since_check']);
  expect(
    selectSuggestions({ tasks: new Map(), operations: [] }, { ...options, maxBytes: 20 }).lines,
  ).toEqual([]);
});
