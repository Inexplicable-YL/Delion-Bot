import { describe, expect, it } from 'vitest';
import { RequestPrefixHistory } from '../../../../src/core/agent/stream/request-prefix-history';
import { RequestTrace } from '../../../../src/core/agent/context/request-trace';
import { summarizeResponse } from '../../../../src/core/agent/context/request-response';
import { requestReport } from '../../../../src/core/agent/context/inspection/request-structure';

const model = {
  id: 'claude-test',
  provider: 'anthropic',
  api: 'anthropic-messages',
  baseUrl: 'https://example.test',
};

function payload(messages: unknown[]) {
  return {
    system: 'system prompt',
    tools: [{ name: 'read', description: 'read', input_schema: { type: 'object' } }],
    messages,
  };
}

describe('request trace', () => {
  it('keeps bounded entries with diffs and normalized usage', () => {
    const trace = new RequestTrace();
    const profile = {
      route: 'route',
      provider: 'anthropic',
      api: 'anthropic-messages',
      model: 'claude-test',
      tools: [],
      toolsDigest: 'tools',
      toolsCacheMarkers: 0,
      system: { blocks: [], digest: 'system', bytes: 0, cacheMarkers: 0 },
      messages: [],
      cachePolicy: 'policy',
      cachePositions: 'positions',
      cacheMarkers: 0,
      bodyBytes: 10,
    };
    const base = {
      accepted: true,
      model,
      profile,
      diff: {
        relation: 'initial' as const,
        sharedMessages: 0,
        sharedBytes: 0,
        previousMessages: 0,
        currentMessages: 0,
        bodyBytesAfter: 10,
      },
    };
    for (let index = 0; index < 40; index++)
      trace.record({ ...base, accepted: index % 2 === 0, timestamp: index });
    expect(trace.size()).toBe(32);
    expect(trace.entries()[0]!.timestamp).toBe(8);
    expect(trace.latest()!.timestamp).toBe(39);
    trace.clear();
    expect(trace.size()).toBe(0);
  });

  it('records accepted and rejected attempts and builds a text-free request report', () => {
    const trace = new RequestTrace();
    const history = new RequestPrefixHistory(trace);
    const first = history.attempt(model);
    first.capture(payload([{ role: 'user', content: 'private first message' }]));
    first.finish(true, { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 });

    const second = history.attempt(model);
    second.capture(
      payload([
        { role: 'user', content: 'private first message' },
        { role: 'assistant', content: [{ type: 'text', text: 'secret assistant reply' }] },
      ]),
    );
    second.finish(false, { input: 150, output: 30, cacheRead: 0, cacheWrite: 0 });

    const third = history.attempt(model);
    third.capture(
      payload([
        { role: 'user', content: 'private first message' },
        { role: 'assistant', content: [{ type: 'text', text: 'secret assistant reply' }] },
      ]),
    );
    third.finish(
      true,
      { input: 160, output: 25, cacheRead: 0, cacheWrite: 0 },
      summarizeResponse({
        role: 'assistant',
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-test',
        timestamp: 0,
        stopReason: 'toolUse',
        content: [
          { type: 'text', text: 'private response text' },
          { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: '/private' } },
        ],
        usage: {
          input: 160,
          output: 25,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 185,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      } as never),
    );

    const entries = trace.entries();
    expect(entries.map((entry) => entry.accepted)).toEqual([true, false, true]);
    expect(entries[1]!.diff.relation).toBe('append');
    expect(entries[2]!.diff.relation).toBe('append');
    expect(entries[2]!.diff.sharedMessages).toBe(1);
    expect(entries[2]!.usage?.promptTokens).toBe(160);

    const report = requestReport(trace);
    expect(report.summary).toMatchObject({
      traceEntries: 3,
      accepted: 2,
      rejected: 1,
      latestAcceptedIndex: 3,
      usageSamples: 3,
      promptTokens: 410,
      outputTokens: 75,
      responseSamples: 1,
      responseOutcomes: { tool_use: 1 },
      responseToolCalls: 1,
    });
    expect(report.rows.map((row) => row.index)).toEqual([3, 2, 1]);
    expect(report.rows[0]).toMatchObject({
      accepted: true,
      model: 'claude-test',
      relation: 'append',
      profile: { tools: 1, declaredToolNames: ['read'] },
      response: {
        outcome: 'tool_use',
        blocks: { text: 1, toolCall: 1 },
        toolCalls: [{ id: 'call-1', name: 'read' }],
      },
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toMatch(
      /private first|secret assistant|system prompt|private response|private\/file/,
    );
  });

  it('measures latency, repeated payloads, and response changes across requests', () => {
    const trace = new RequestTrace();
    const profile = {
      route: 'route',
      provider: 'anthropic',
      api: 'anthropic-messages',
      model: 'claude-test',
      tools: [],
      toolsDigest: 'tools',
      toolsCacheMarkers: 0,
      system: { blocks: [], digest: 'system', bytes: 0, cacheMarkers: 0 },
      messages: [],
      cachePolicy: 'policy',
      cachePositions: 'positions',
      cacheMarkers: 0,
      bodyBytes: 100,
    };
    const diff = {
      relation: 'initial' as const,
      sharedMessages: 0,
      sharedBytes: 0,
      previousMessages: 1,
      currentMessages: 1,
      bodyBytesAfter: 100,
    };
    const response = (text: string, id: string) =>
      summarizeResponse({
        role: 'assistant',
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-test',
        timestamp: 0,
        stopReason: 'toolUse',
        content: [
          { type: 'text', text },
          { type: 'toolCall', id, name: 'read', arguments: { path: 'same' } },
        ],
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      } as never);
    trace.record({
      elapsedMs: 100,
      accepted: true,
      model,
      profile,
      diff,
      response: response('first reply', 'call-1'),
    });
    trace.record({
      elapsedMs: 200,
      accepted: true,
      model,
      profile: { ...profile, bodyBytes: 150 },
      diff,
      response: response('second reply', 'call-2'),
    });
    const report = requestReport(trace);
    expect(trace.entries()[1]!.responseDiff).toMatchObject({
      changed: true,
      textChanged: true,
    });
    expect(report.summary.trends).toMatchObject({
      latencySamples: 2,
      averageLatencyMs: 150,
      maxLatencyMs: 200,
      firstBodyBytes: 100,
      latestBodyBytes: 150,
      bodyGrowthBytes: 50,
      bodyGrowthPercent: 50,
      identicalPayloads: 1,
      responseChanges: 1,
      responseTools: 2,
      repeatedTools: [{ name: 'read', count: 2 }],
    });
    expect(report.rows[0]).toMatchObject({ elapsedMs: 200, responseDiff: { changed: true } });
  });
});
