import { expect, it } from 'vitest';
import { checkSummaryQuality } from '../../../../src/core/agent/context/summary-quality';

it('accepts ordinary summaries and trims surrounding whitespace', () => {
  const result = checkSummaryQuality(
    '  Updated the parser and reran tests.\nRemaining: two failures. ',
  );
  expect(result.usable).toBe(true);
  expect(result.issues).toEqual([]);
  expect(result.normalized).toBe('Updated the parser and reran tests.\nRemaining: two failures.');
});

it('rejects empty and content-free summaries', () => {
  expect(checkSummaryQuality('').issues).toEqual(['empty']);
  expect(checkSummaryQuality(' \n ').issues).toEqual(['empty']);
  expect(checkSummaryQuality('... ---').issues).toContain('no-content');
  expect(checkSummaryQuality('---').usable).toBe(false);
});

it('accepts quoted separator lines in ordinary summaries', () => {
  const quoted = 'Two unit tests still fail after the parser change.\n' + '-'.repeat(70) + '\n';
  expect(checkSummaryQuality(quoted + 'Next: fix comment scanning in templates.').usable).toBe(
    true,
  );
});

it('rejects degenerate loops and duplicated lines', () => {
  expect(checkSummaryQuality('Goal' + '!'.repeat(400)).issues).toContain('repetitive');
  expect(checkSummaryQuality('a'.repeat(80)).issues).toContain('repetitive');
  const line =
    'The file was reopened and the same test continues to fail with the identical error.';
  const duplicated = Array.from({ length: 5 }, () => line).join('\n');
  expect(checkSummaryQuality(duplicated).issues).toContain('duplicated-lines');
  const short = Array.from({ length: 5 }, () => 'same').join('\n');
  expect(checkSummaryQuality(short).usable).toBe(false);
  const varied = ['first point', 'second point', 'third point', 'fourth point'].join('\n');
  expect(checkSummaryQuality(varied).usable).toBe(true);
});
