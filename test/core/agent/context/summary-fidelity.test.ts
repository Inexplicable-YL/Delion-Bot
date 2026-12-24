import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { auditCompaction } from '../../../../src/core/agent/context/compaction-audit';
import {
  summaryFidelity,
  summaryFidelityCounts,
  normalizeFileLists,
  summaryFileLists,
  summaryFilesCheck,
} from '../../../../src/core/agent/context/summary-fidelity';

function toolMessages(): AgentMessage[] {
  return [
    {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'local',
      model: 'one',
      timestamp: 1,
      stopReason: 'toolUse',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      content: [
        { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'src/a.ts' } },
        { type: 'toolCall', id: 'call-2', name: 'write', arguments: { path: 'src/b.ts' } },
        { type: 'toolCall', id: 'call-3', name: 'run_code', arguments: { code: 'edit()' } },
      ],
    },
    {
      role: 'toolResult',
      toolCallId: 'call-3',
      toolName: 'run_code',
      content: [{ type: 'text', text: 'error: failed' }],
      isError: true,
      timestamp: 2,
      nestedCalls: {
        complete: true,
        calls: [
          {
            id: 'nested-1',
            name: 'edit',
            status: 'ok',
            arguments: { path: 'src\\c.ts' },
          },
        ],
      },
    },
  ] as AgentMessage[];
}

describe('summary fidelity', () => {
  it('measures file, tool, and issue coverage between source messages and a summary', () => {
    const fidelity = summaryFidelity(
      toolMessages(),
      '## Goal\nUpdated src/b.ts and c.ts after reading src/a.ts. Fixed the failing test with edit. Run with run_code.\n<modified-files>\nsrc/b.ts\nsrc/c.ts\n</modified-files>\n<read-files>\nsrc/a.ts\n</read-files>',
    );
    expect(fidelity).toEqual({
      files: { total: 3, mentioned: 3, missing: [] },
      modifiedFiles: { total: 2, mentioned: 2, missing: [] },
      tools: { total: 4, mentioned: 2, missing: ['read', 'write'] },
      issues: { count: 1, mentioned: true },
    });
    expect(summaryFidelityCounts(fidelity)).toEqual({
      files: 3,
      mentionedFiles: 3,
      modifiedFiles: 2,
      mentionedModifiedFiles: 2,
      tools: 4,
      mentionedTools: 2,
      issues: 1,
      issuesMentioned: true,
    });
    const weak = summaryFidelity(toolMessages(), '## Goal\nDone.');
    expect(weak.files).toEqual({
      total: 3,
      mentioned: 0,
      missing: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
    });
    expect(weak.modifiedFiles.missing).toEqual(['src/b.ts', 'src/c.ts']);
    expect(weak.tools.missing).toEqual(['edit', 'read', 'run_code', 'write']);
    expect(weak.issues).toEqual({ count: 1, mentioned: false });
  });

  it('counts deleted files as modified in fidelity', () => {
    const messages = [
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-delete', name: 'delete', arguments: { path: 'old.ts' } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'call-delete',
        toolName: 'delete',
        content: [{ type: 'text', text: 'deleted' }],
        isError: false,
      },
    ] as never as AgentMessage[];
    const fidelity = summaryFidelity(messages, 'Deleted old.ts with delete.');
    expect(summaryFidelityCounts(fidelity)).toMatchObject({
      files: 1,
      mentionedFiles: 1,
      modifiedFiles: 1,
      mentionedModifiedFiles: 1,
      tools: 1,
      mentionedTools: 1,
    });
  });

  it('lists a file once when its path uses both separators', () => {
    expect(
      normalizeFileLists(['src/a.ts', 'src/b.ts', './src/b.ts'], ['src\\a.ts', 'src/a.ts']),
    ).toEqual({ readFiles: ['src/b.ts'], modifiedFiles: ['src\\a.ts'] });
  });

  it('checks summary file lists against recorded file lists', () => {
    const lists = summaryFileLists(
      '<modified-files>\n./src/b.ts\nsrc\\b.ts\nsrc/d.ts\n</modified-files>\n<read-files>\nsrc/a.ts\n</read-files>',
    );
    expect(lists.read).toMatchObject({ present: true, values: ['src/a.ts'], duplicates: 0 });
    expect(lists.modified).toMatchObject({
      present: true,
      values: ['src/b.ts', 'src/d.ts'],
      duplicates: 1,
      unclosed: false,
    });
    const check = summaryFilesCheck(
      '<modified-files>\n./src/b.ts\nsrc\\b.ts\nsrc/d.ts\n</modified-files>\n<read-files>\nsrc/a.ts\n</read-files>',
      { modifiedFiles: ['src/b.ts', 'src/c.ts'], readFiles: ['src/a.ts', 'src/e.ts'] },
    );
    expect(check.discrepancies).toEqual([
      { kind: 'read', missing: ['src/e.ts'], unexpected: [] },
      { kind: 'modified', missing: ['src/c.ts'], unexpected: ['src/d.ts'] },
    ]);
    expect(summaryFileLists('plain summary').present).toBe(false);
    expect(summaryFileLists('<modified-files>\nsrc/a.ts').modified.unclosed).toBe(true);
  });
});

describe('summary fidelity audit integration', () => {
  it('reports file-list mismatches and attaches fidelity counts when source messages are provided', () => {
    const audit = auditCompaction({
      summary:
        '## Goal\nFinish.\n<modified-files>\nsrc/b.ts\nsrc/b.ts\nsrc/d.ts\n</modified-files>\n<read-files>\nsrc/a.ts\n',
      details: { modifiedFiles: ['src/b.ts', 'src/c.ts'], readFiles: ['src/a.ts', 'src/e.ts'] },
      beforeTokens: 1000,
      afterTokens: 400,
      window: 32000,
      firstKeptEntryId: 'entry-1',
      sourceMessages: toolMessages(),
    });
    expect(audit.valid).toBe(true);
    expect(audit.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['duplicate-file-list', 'missing-file-list', 'unexpected-file-list']),
    );
    expect(audit.summary.codes).toMatchObject({
      'duplicate-file-list': 1,
      'missing-file-list': 2,
      'unexpected-file-list': 1,
    });
    expect(audit.metrics?.fidelity).toEqual({
      files: 3,
      mentionedFiles: 2,
      modifiedFiles: 2,
      mentionedModifiedFiles: 1,
      tools: 4,
      mentionedTools: 0,
      issues: 1,
      issuesMentioned: false,
    });
    expect(audit.summary.fidelity).toEqual(audit.metrics?.fidelity);
  });

  it('flags unclosed file-list tags without touching summaries that have no file lists', () => {
    const unclosed = auditCompaction({
      summary: '## Goal\nFinish.\n<modified-files>\nsrc/a.ts\n',
      beforeTokens: 1000,
      afterTokens: 400,
      firstKeptEntryId: 'entry-1',
    });
    expect(unclosed.issues.map((issue) => issue.code)).toContain('unclosed-file-list');
    const plain = auditCompaction({
      summary: '## Goal\nFinish.\n',
      details: { modifiedFiles: ['src/a.ts'] },
      beforeTokens: 1000,
      afterTokens: 400,
      firstKeptEntryId: 'entry-1',
    });
    expect(plain.issues).toEqual([]);
    expect(plain.summary.fidelity).toBeUndefined();
  });
});
