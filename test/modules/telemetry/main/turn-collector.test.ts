import { expect, it } from 'vitest';
import { TurnTelemetryCollector } from '../../../../src/modules/telemetry/main/turn-collector';

it('合并 PTC 执行统计与轮次骨架，生成合法的 TurnTelemetry 载荷', () => {
  const collector = new TurnTelemetryCollector();
  collector.recordProgram({
    sessionId: 'sess-1',
    outcome: 'completed',
    batches: 2,
    elapsedMs: 420,
    argumentBytes: 180,
    replyBytes: 6400,
    scheduling: { parallel: 3, serial: 1 },
  });

  const turn = collector.consumeTurnReport({
    sessionId: 'sess-1',
    source: 'direct',
    outcome: 'completed',
    readOnly: false,
    durationMs: 2500,
    firstEventMs: 120,
    firstReplyMs: 350,
    firstActionMs: 500,
    model: { provider: 'openai', api: 'openai-responses', id: 'gpt-5', contextWindow: 128000 },
    steps: { ends: 3 },
    requests: {
      usage: {
        input: 2000,
        output: 600,
        cacheRead: 8000,
        cacheWrite: 500,
        prompt: 10500,
        peakContext: 32000,
      },
      responses: {
        completed: 1,
        toolUse: 2,
        failed: 0,
        truncated: 0,
        cancelled: 0,
        deferred: 0,
        pending: 0,
      },
      characters: { text: 420, thinking: 150, arguments: 260 },
      compaction: { completed: 1, failed: 0 },
    },
    attempts: {
      main: {
        sent: 3,
        discardedUsage: { total: 400 },
        payload: { bytes: 18000, largest: 9000 },
        media: { resent: 0 },
      },
      compaction: { usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 200 } },
    },
    tools: {
      parents: { started: 2, maxConcurrent: 2, busyMs: 800, combinedMs: 1200 },
      nested: { started: 4 },
      total: { statuses: { completed: 5, failed: 1, denied: 0, interrupted: 0 } },
      argBytes: 900,
      resultBytes: 1600,
      ptcOutputBytes: 400,
      byTool: [
        {
          name: 'run_code',
          category: 'program',
          calls: 1,
          nested: 0,
          failed: 0,
          denied: 0,
          durationMs: 420,
          inputBytes: 180,
          outputBytes: 400,
        },
        {
          name: 'edit',
          category: 'edit',
          calls: 1,
          nested: 0,
          failed: 0,
          denied: 0,
          durationMs: 50,
          inputBytes: 100,
          outputBytes: 240,
        },
      ],
      sequence: [
        { tool: 'run_code', count: 1, parallel: false, ptc: true, ok: true },
        { tool: 'edit', count: 1, parallel: false, ptc: false, ok: true },
      ],
      edits: {
        editCalls: 1,
        editSucceeded: 1,
        writeCalls: 0,
        writeSucceeded: 0,
        inputBytes: 100,
        outputBytes: 240,
        addedLines: 8,
        removedLines: 3,
        filesTouched: 1,
      },
    },
    evaluation: {
      outcome: 'delivered',
      time: {
        overlapMs: 250,
        phases: {
          model: { ms: 1400 },
          tools: { ms: 800 },
          retry: { ms: 0 },
          compaction: { ms: 200 },
          idle: { ms: 100 },
        },
      },
      delivery: { actions: { maxConsecutiveFailures: 1, invalidArguments: 0 } },
      compaction: { attempts: [{ releasedTokens: 12000 }] },
    },
    errors: [
      { stage: 'ptc', code: 'UPSTREAM_ERROR', tool: 'web_fetch', snippet: 'HTTP 502 from [host]' },
    ],
  });

  expect(turn).not.toBeNull();
  expect(turn?.model).toBe('gpt-5');
  expect(turn?.tokens.peak_context).toBe(32000);
  expect(turn?.requests.compaction_released_tokens).toBe(12000);
  expect(turn?.ptc).toMatchObject({
    runs: 1,
    completed: 1,
    batches: 2,
    child_calls: 4,
    parallel_children: 3,
    serial_children: 1,
    reply_bytes: 6400,
    output_bytes: 400,
  });
  expect(turn?.edits).toMatchObject({ added_lines: 8, removed_lines: 3, files_touched: 1 });
  expect(turn?.errors).toEqual([
    { stage: 'ptc', code: 'UPSTREAM_ERROR', tool: 'web_fetch', snippet: 'HTTP 502 from [host]' },
  ]);
});
