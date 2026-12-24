import { expect, it } from 'vitest';
import { auditCompaction } from '../../../../src/core/agent/context/compaction-audit';
import { checkSummaryQuality } from '../../../../src/core/agent/context/summary-quality';
import {
  repairSummary,
  summaryStructure,
} from '../../../../src/core/agent/context/summary-structure';

it('repairs wrapped, prefaced, and duplicated generated summaries', () => {
  const repeated =
    'The parser still drops comments inside nested template literals during scanning.';
  const raw = [
    '```markdown',
    'Here is the summary:',
    '## Goal',
    'Fix the parser.',
    '',
    ...Array.from({ length: 4 }, () => repeated),
    '```',
  ].join('\n');
  const repaired = repairSummary(raw);
  expect(repaired.repairs).toEqual(['fences', 'preamble', 'duplicate-lines']);
  expect(repaired.text).toBe(['## Goal', 'Fix the parser.', '', repeated].join('\n'));
  expect(checkSummaryQuality(repaired.text).usable).toBe(true);
});

it('keeps short repeated bullet content only once', () => {
  const repaired = repairSummary('- ran tests\n- ran tests\n- updated docs');
  expect(repaired.repairs).toEqual(['duplicate-lines']);
  expect(repaired.text).toBe('- ran tests\n- updated docs');
});

it('keeps repeated lines inside code blocks usable', () => {
  const block = [
    '```ts',
    'if (a) {',
    '  if (b) {',
    '    run();',
    '  }',
    '}',
    ...Array.from({ length: 4 }, () => "expect(result).toEqual({ status: 'ok' });"),
    '```',
  ].join('\n');
  const repaired = repairSummary('## Goal\nFix the parser.\n' + block);
  expect(repaired.repairs).toEqual([]);
  expect(repaired.text).toContain(block);
  expect(checkSummaryQuality(repaired.text).usable).toBe(true);
});

it('parses headings, code fences, checklists, and structural issues', () => {
  const text = [
    'Intro line.',
    '## Goal',
    'Ship the parser.',
    '## Empty',
    '## Checklist',
    '- [x] Read code',
    '- [ ] Run tests',
    '```ts',
    '# not a heading',
    'const a = 1;',
    '```',
    '## goal',
  ].join('\n');
  const structure = summaryStructure(text);
  expect(structure).toMatchObject({
    lines: 12,
    sections: [
      { heading: 'Goal', level: 2, bullets: 0, empty: false },
      { heading: 'Empty', level: 2, bullets: 0, empty: true },
      { heading: 'Checklist', level: 2, bullets: 2, empty: false },
      { heading: 'goal', level: 2, bullets: 0, empty: true },
    ],
    bullets: 2,
    checkboxes: 2,
    fences: 2,
  });
  expect(structure.preambleBytes).toBe(Buffer.byteLength('Intro line.'));
  expect(structure.issues).toEqual(
    expect.arrayContaining([
      { code: 'duplicate-heading', heading: 'goal' },
      { code: 'empty-section', heading: 'Empty' },
      { code: 'empty-section', heading: 'goal' },
    ]),
  );
  expect(summaryStructure('```ts\nconst x = 1;').issues).toContainEqual({
    code: 'unclosed-fence',
  });
});

it('reports summary structure issues through compaction audits', () => {
  const audit = auditCompaction({
    summary: '## Goal\n## Goal\n',
    details: { modifiedFiles: [], readFiles: [], segments: [] },
    beforeTokens: 1000,
    afterTokens: 200,
    window: 8000,
    firstKeptEntryId: 'entry-1',
  });
  expect(audit.issues.map((issue) => issue.code)).toEqual(
    expect.arrayContaining(['duplicate-summary-heading', 'empty-summary-section']),
  );
  expect(audit.metrics?.summarySections).toBe(2);
  expect(
    auditCompaction({
      summary: 'plain notes without headings',
      beforeTokens: 100,
      afterTokens: 20,
      firstKeptEntryId: 'entry-1',
    }).valid,
  ).toBe(true);
});
