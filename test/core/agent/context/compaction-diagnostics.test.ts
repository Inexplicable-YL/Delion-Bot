import { describe, expect, it } from 'vitest';
import {
  classifyCompactionFailure,
  CompactionDiagnostics,
} from '../../../../src/core/agent/context/compaction-diagnostics';

describe('compaction diagnostics', () => {
  it('tracks completed, trimmed, and failed attempts', () => {
    const diagnostics = new CompactionDiagnostics();
    const first = diagnostics.begin({
      reason: 'threshold',
      model: 'claude-test',
      beforeTokens: 4000,
      beforeMessages: 20,
    });
    diagnostics.finish(first, { outcome: 'summary', afterTokens: 1000, segments: 3 });
    const second = diagnostics.begin({ reason: 'overflow', beforeTokens: 9000 });
    diagnostics.finish(second, { outcome: 'trim', afterTokens: 3000 });
    const third = diagnostics.begin({ reason: 'manual', beforeTokens: 5000 });
    diagnostics.fail(third, new Error('429 too many requests'));
    const fourth = diagnostics.begin({ reason: 'manual' });
    diagnostics.finish(fourth, { outcome: 'cancelled' });
    const entries = diagnostics.entries();
    expect(entries.map((entry) => entry.outcome)).toEqual([
      'summary',
      'trim',
      'failed',
      'cancelled',
    ]);
    expect(entries[0]).toMatchObject({
      savedTokens: 3000,
      reductionPercent: 75,
      segments: 3,
      model: 'claude-test',
    });
    expect(entries[2]).toMatchObject({ failureCode: 'rate-limit' });
    expect(entries.every((entry) => typeof entry.durationMs === 'number')).toBe(true);
    expect(diagnostics.latest()!.outcome).toBe('cancelled');
    expect(diagnostics.summary()).toMatchObject({
      attempts: 4,
      summaries: 1,
      trims: 1,
      cancelled: 1,
      failed: 1,
      failureRate: 0.33,
      savedTokens: 9000,
      averageReductionPercent: 71,
      reasons: { threshold: 1, overflow: 1, manual: 2 },
      failureCodes: { 'rate-limit': 1 },
    });
  });

  it('tracks summary request usage and aggregates cost', () => {
    const diagnostics = new CompactionDiagnostics();
    const first = diagnostics.begin({ reason: 'threshold' });
    diagnostics.finish(first, {
      outcome: 'summary',
      usage: {
        input: 1000,
        output: 200,
        cacheRead: 400,
        cacheWrite: 100,
        cost: { input: 0.001, output: 0.002, cacheRead: 0.0005, total: 0.0035 },
      },
    });
    const second = diagnostics.begin({ reason: 'overflow' });
    diagnostics.finish(second, {
      outcome: 'summary',
      usage: { inputTokens: 500, outputTokens: 100 },
    });
    const empty = diagnostics.begin({ reason: 'manual' });
    diagnostics.finish(empty, { outcome: 'summary', usage: { input: 0, output: 0 } });
    expect(diagnostics.entries()[0]?.usage).toEqual({
      input: 1000,
      output: 200,
      cacheRead: 400,
      cacheWrite: 100,
      promptTokens: 1500,
      totalTokens: 1700,
      cost: {
        input: 0.001,
        output: 0.002,
        cacheRead: 0.0005,
        cacheWrite: 0,
        total: 0.0035,
        valid: true,
      },
    });
    expect(diagnostics.entries()[2]?.usage).toBeUndefined();
    expect(diagnostics.summary()).toMatchObject({
      attempts: 3,
      usage: {
        samples: 2,
        promptTokens: 2000,
        outputTokens: 300,
        cacheReadTokens: 400,
        cacheWriteTokens: 100,
        cachedPercent: 25,
        costTotal: 0.0035,
      },
    });
  });

  it('caps retained attempts and classifies failures', () => {
    const diagnostics = new CompactionDiagnostics();
    for (let index = 0; index < 80; index++)
      diagnostics.begin({ reason: index % 2 ? 'manual' : 'threshold' });
    expect(diagnostics.entries()).toHaveLength(64);
    expect(diagnostics.summary()).toMatchObject({ attempts: 64, running: 64 });
    diagnostics.clear();
    expect(diagnostics.entries()).toEqual([]);
    expect(classifyCompactionFailure(new Error('request abort'))).toBe('aborted');
    expect(classifyCompactionFailure(new Error('context window overflow'))).toBe('overflow');
    expect(
      classifyCompactionFailure(new Error('Summarization failed: attempted to call a tool')),
    ).toBe('tool-call');
    expect(classifyCompactionFailure(new Error('ETIMEDOUT'))).toBe('timeout');
    expect(classifyCompactionFailure('something unusual')).toBe('unknown');
  });
});
