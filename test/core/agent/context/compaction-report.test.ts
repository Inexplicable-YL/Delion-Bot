import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { CompactionDiagnostics } from '../../../../src/core/agent/context/compaction-diagnostics';
import { compactionReport } from '../../../../src/core/agent/context/report/compaction';

const branch = [
  { type: 'message', id: 'entry-1', timestamp: '2026-01-01T00:00:00.000Z' },
  { type: 'message', id: 'entry-2', timestamp: '2026-01-01T00:00:01.000Z' },
  {
    type: 'compaction',
    id: 'compact-1',
    timestamp: '2026-01-01T00:00:02.000Z',
    summary: 'private summary text that was compacted',
    tokensBefore: 2000,
    firstKeptEntryId: 'entry-2',
    usage: { input: 1000, output: 200, cacheRead: 400, cacheWrite: 100 },
    details: {
      modifiedFiles: ['src/a.ts'],
      readFiles: ['README.md'],
      segments: [{ summary: 'private segment', request: 'private request' }],
    },
  },
  {
    type: 'compaction',
    id: 'compact-2',
    timestamp: '2026-01-01T00:00:03.000Z',
    summary: '',
    tokensBefore: 3000,
    firstKeptEntryId: 'entry-2',
    details: { readFiles: ['src/a.ts', 'src/a.ts'] },
  },
] as unknown as SessionEntry[];

describe('compaction report', () => {
  it('lists stored compactions with structural audit summaries', () => {
    const diagnostics = new CompactionDiagnostics();
    const attempt = diagnostics.begin({
      reason: 'threshold',
      model: 'one',
      beforeTokens: 4000,
    });
    diagnostics.finish(attempt, {
      outcome: 'summary',
      afterTokens: 900,
      usage: { input: 800, output: 100, cacheRead: 200 },
    });
    const report = compactionReport({
      branch,
      diagnostics,
      modelId: 'one',
      window: 32000,
    });
    expect(report.summary).toMatchObject({
      storedCompactions: 2,
      storedTokensBefore: 5000,
      validAudits: 1,
      invalidAudits: 1,
      summaryQuality: {
        sampled: 2,
        usable: 1,
        unusable: 1,
        usablePercent: 50,
        issues: { empty: 1 },
      },
      usage: {
        samples: 2,
        promptTokens: 2500,
        outputTokens: 300,
        cacheReadTokens: 600,
        cacheWriteTokens: 100,
        cachedPercent: 28,
      },
    });
    expect(report.rows.map((row) => row.source)).toEqual(['attempt', 'stored', 'stored']);
    expect(report.rows.find((row) => row.id === 'compact-1')).toMatchObject({
      firstKeptEntryId: 'entry-2',
      modifiedFiles: 1,
      readFiles: 1,
      segments: 1,
      quality: { usable: true, issues: [] },
      audit: { valid: true, errors: 0, warnings: 0 },
      usage: {
        input: 1000,
        output: 200,
        cacheRead: 400,
        cacheWrite: 100,
        promptTokens: 1500,
        totalTokens: 1700,
      },
    });
    expect(report.rows.find((row) => row.id === 'compact-2')).toMatchObject({
      quality: { usable: false, issues: ['empty'] },
      audit: {
        valid: false,
        codes: { 'empty-summary': 1, 'duplicate-file': 1 },
      },
    });
    expect(report.rows.find((row) => row.source === 'attempt')).toMatchObject({
      outcome: 'summary',
      savedTokens: 3100,
      usage: {
        input: 800,
        output: 100,
        cacheRead: 200,
        cacheWrite: 0,
        promptTokens: 1000,
        totalTokens: 1100,
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/private summary|private segment|private request/);
  });
});

it('checks stored summary fidelity against the messages each compaction replaced', () => {
  const toolCall = (id: string, name: string, path: string) => ({
    type: 'toolCall' as const,
    id,
    name,
    arguments: { path },
  });
  const message = (id: string, body: Record<string, unknown>) =>
    ({ type: 'message', id, timestamp: '2026-01-01T00:00:00.000Z', message: body }) as never;
  const branch = [
    message('entry-1', {
      role: 'assistant',
      content: [
        toolCall('call-write', 'write', 'src/a.ts'),
        toolCall('call-read', 'read', 'README.md'),
      ],
      timestamp: 1,
    }),
    message('entry-2', {
      role: 'toolResult',
      toolCallId: 'call-write',
      toolName: 'write',
      content: [{ type: 'text', text: 'written' }],
      timestamp: 2,
    }),
    message('entry-3', {
      role: 'toolResult',
      toolCallId: 'call-read',
      toolName: 'read',
      content: [{ type: 'text', text: 'read' }],
      timestamp: 3,
    }),
    message('entry-4', { role: 'user', content: 'Continue', timestamp: 4 }),
    {
      type: 'compaction',
      id: 'compact-1',
      timestamp: '2026-01-01T00:00:05.000Z',
      summary: '## Summary\nUpdated src/a.ts with write; read remains available.',
      tokensBefore: 2000,
      firstKeptEntryId: 'entry-4',
    },
  ] as unknown as SessionEntry[];
  const report = compactionReport({
    branch,
    window: 32000,
    estimate: (message) => (message.role === 'user' ? 50 : 25),
  });
  const row = report.rows[0]!;
  if (row.source !== 'stored') throw Error('missing stored compaction row');
  expect(row).toMatchObject({
    id: 'compact-1',
    keptTokens: 50,
    estimatedAfterTokens: row.summaryTokens + 50,
    structure: {
      sections: 1,
      lines: 2,
      bullets: 0,
      checkboxes: 0,
      fences: 0,
      emptySections: 0,
      issues: 0,
    },
    quality: { usable: true, issues: [] },
    audit: {
      fidelity: {
        files: 2,
        mentionedFiles: 1,
        modifiedFiles: 1,
        mentionedModifiedFiles: 1,
        tools: 2,
        mentionedTools: 2,
        issues: 0,
        issuesMentioned: true,
      },
    },
  });
  expect(row.savedTokens).toBe(2000 - row.summaryTokens - 50);
  expect(row.reductionPercent).toBe(Math.round((row.savedTokens! * 1000) / 2000) / 10);
  expect(report.summary).toMatchObject({
    storedKeptTokens: 50,
    storedEstimatedAfterTokens: row.estimatedAfterTokens,
    storedSavedTokens: row.savedTokens,
    averageStoredReductionPercent: row.reductionPercent,
    fidelity: {
      files: 2,
      mentionedFiles: 1,
      modifiedFiles: 1,
      mentionedModifiedFiles: 1,
      tools: 2,
      mentionedTools: 2,
      issues: 0,
      issuesMentioned: true,
    },
    fileMentionPercent: 50,
    modifiedMentionPercent: 100,
    toolMentionPercent: 100,
    summaryStructure: {
      sections: 1,
      lines: 2,
      bullets: 0,
      checkboxes: 0,
      fences: 0,
      emptySections: 0,
      issues: 0,
    },
    summaryQuality: {
      sampled: 1,
      usable: 1,
      unusable: 0,
      usablePercent: 100,
    },
  });
  expect(JSON.stringify(report)).not.toMatch(/src\/a\.ts|README\.md|Continue|written/);
});
