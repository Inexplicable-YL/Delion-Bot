import { describe, expect, it } from 'vitest';
import { auditCompaction } from '../../../../src/core/agent/context/compaction-audit';

const summary = '## Goal\nFinish the task.\n\n## Progress\n- First step completed.\n';
const details = {
  modifiedFiles: ['src/a.ts'],
  readFiles: ['README.md'],
  segments: [{ summary: 'Segment one', request: 'request evidence' }],
};

describe('compaction audit', () => {
  it('accepts a compact result with valid summary and details', () => {
    const audit = auditCompaction({
      summary,
      details,
      beforeTokens: 5000,
      afterTokens: 800,
      window: 32000,
      firstKeptEntryId: 'entry-2',
      entryIds: new Set(['entry-1', 'entry-2']),
      modelId: 'claude-test',
    });
    expect(audit.valid).toBe(true);
    expect(audit.issues).toEqual([]);
    expect(audit.metrics).toMatchObject({
      tokenReduction: 4200,
      reductionPercent: 84,
      segments: 1,
    });
    expect(audit.summary).toEqual({ valid: true, errors: 0, warnings: 0, codes: {} });
  });

  it('reports structural, quality, and budget problems', () => {
    const segments = Array.from({ length: 65 }, (_, index) => ({
      summary: index === 5 ? ' ' : `segment ${index}`,
      request: '',
    }));
    const audit = auditCompaction({
      summary: '',
      details: {
        modifiedFiles: ['src/a.ts', 'src/a.ts', ''],
        readFiles: ['src/a.ts'],
        segments,
      },
      beforeTokens: 1000,
      afterTokens: 1500,
      window: 1200,
      firstKeptEntryId: 'missing',
      entryIds: new Set(['entry-1']),
    });
    expect(audit.valid).toBe(false);
    expect(audit.summary.codes).toMatchObject({
      'empty-summary': 1,
      'no-token-reduction': 1,
      'token-overflow': 1,
      'missing-kept-entry': 1,
      'duplicate-file': 1,
      'empty-file-path': 1,
      'file-overlap': 1,
      'excessive-segments': 1,
      'empty-segment-summary': 1,
    });
    expect(audit.summary.errors).toBeGreaterThanOrEqual(5);
    expect(audit.summary.warnings).toBeGreaterThanOrEqual(3);
  });

  it('reports invalid details and long or low-quality summaries', () => {
    const invalid = auditCompaction({
      summary: 'a'.repeat(64) + 'hello world'.repeat(20),
      details: { modifiedFiles: 'not-an-array' },
      beforeTokens: -1,
      afterTokens: Number.NaN,
      window: 60,
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'summary-quality',
        'missing-first-kept',
        'invalid-tokens',
        'invalid-details',
        'summary-exceeds-window',
      ]),
    );
    const overflowing = auditCompaction({
      summary,
      afterTokens: 500,
      window: 100,
      firstKeptEntryId: 'entry-1',
    });
    expect(overflowing.issues.map((issue) => issue.code)).toContain('token-overflow');
  });
});
