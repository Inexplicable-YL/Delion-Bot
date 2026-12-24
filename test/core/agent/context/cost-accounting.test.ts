import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage, type Usage } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { costReport } from '../../../../src/core/agent/context/cost-accounting';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';
import { ToolCalibration } from '../../../../src/core/agent/context/tool-calibration';
import { UsageCalibration } from '../../../../src/core/agent/context/usage-calibration';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { estimateTokens, type SessionEntry } from '@earendil-works/pi-coding-agent';

const model = {
  id: 'one',
  provider: 'local',
  api: 'openai-completions' as const,
  contextWindow: 32000,
  maxTokens: 4096,
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
};

function assistant(
  timestamp: number,
  prompt: number,
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    totalFromProvider?: boolean;
  },
  cacheRead = 0,
) {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'local',
    model: 'one',
    timestamp,
    stopReason: 'stop',
    content: [{ type: 'text', text: 'ok' }],
    usage: {
      input: prompt - cacheRead,
      cacheRead,
      cacheWrite: 0,
      output: 100,
      totalTokens: prompt + 100,
      cost,
    },
  } as AgentMessage;
}

function branch(messages: AgentMessage[]) {
  return messages.map((message, index) => ({
    type: 'message',
    id: String(index),
    parentId: index ? String(index - 1) : null,
    timestamp: new Date(message.timestamp).toISOString(),
    message,
  })) as SessionEntry[];
}

it('aggregates reported and catalog-priced request costs with cache savings', () => {
  const messages = [
    { role: 'user', content: 'first', timestamp: 1 } as AgentMessage,
    assistant(2, 1_000_000, {
      input: 0.001,
      output: 0.002,
      cacheRead: 0.0005,
      cacheWrite: 0,
      total: 0.0035,
      totalFromProvider: true,
    }),
    assistant(
      3,
      3_100_000,
      {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
      2_000_000,
    ),
  ];
  const report = costReport(branch(messages), { model });
  expect(report.rows).toHaveLength(2);
  expect(report.rows[0]).toMatchObject({
    timestamp: 3,
    prompt: 3_100_000,
    cacheRead: 2_000_000,
    cachedPercent: 65,
    cost: {
      input: 3.3,
      output: 0.0015,
      cacheRead: 0.6,
      cacheWrite: 0,
      total: 3.9015,
      source: 'catalog',
    },
    cacheSavings: 5.4,
  });
  expect(report.rows[1]).toMatchObject({
    timestamp: 2,
    cost: { total: 0.0035, source: 'provider' },
  });
  expect(report.summary).toMatchObject({
    requests: 2,
    pricedRequests: 2,
    input: 2_100_000,
    output: 200,
    cacheRead: 2_000_000,
    cachedPercent: 49,
    cost: { input: 3.301, output: 0.0035, cacheRead: 0.6005, cacheWrite: 0, total: 3.905 },
    cacheSavings: 5.4,
  });
  expect(report.summary.models).toEqual([
    expect.objectContaining({ model: 'one', requests: 2, cost: 3.905 }),
  ]);
});

it('keeps earlier requests and the summary itself in the cost after compaction', () => {
  const cost = { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.2 };
  const entries = branch([assistant(1, 1000, cost), assistant(3, 1000, cost)]);
  const { usage } = assistant(2, 500, { ...cost, total: 0.3 }) as { usage: Usage };
  const compaction: SessionEntry = {
    type: 'compaction',
    id: 'c',
    parentId: '0',
    timestamp: new Date(2).toISOString(),
    summary: 'earlier work',
    firstKeptEntryId: '1',
    tokensBefore: 1000,
    usage,
  };
  const report = costReport([entries[0]!, compaction, entries[1]!], { model });
  expect(report.summary.cost?.total).toBe(0.7);
  expect(report.rows.map((row) => row.kind)).toEqual([undefined, 'compaction', undefined]);
});

it('exposes cost and calibration context views without leaking message text', async () => {
  await preloadPi();
  const calibration = new UsageCalibration();
  const endpoint = { ...model, baseUrl: 'https://gateway.invalid/v1' };
  calibration.begin(endpoint, 100);
  calibration.record({
    ...assistant(2, 120, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
    usage: {
      input: 120,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      totalTokens: 130,
      cost: { input: 0.00036, output: 0.00015, cacheRead: 0, cacheWrite: 0, total: 0.00051 },
    },
  } as never);
  calibration.begin(endpoint, 140);
  calibration.record({
    ...assistant(4, 180, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }),
    usage: {
      input: 180,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      totalTokens: 190,
      cost: { input: 0.00054, output: 0.00015, cacheRead: 0, cacheWrite: 0, total: 0.00069 },
    },
  } as never);
  const messages = [
    { role: 'user', content: 'private question', timestamp: 1 } as AgentMessage,
    assistant(2, 120, {
      input: 0.00036,
      output: 0.00015,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0.00051,
      totalFromProvider: true,
    }),
    assistant(4, 180, {
      input: 0.00054,
      output: 0.00015,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0.00069,
      totalFromProvider: true,
    }),
  ];
  const inspect = (context: 'cost' | 'calibration') =>
    JSON.parse(
      inspectProjection(
        { context },
        branch(messages),
        messages,
        model,
        estimateTokens,
        getCurrentSystemMessage,
        { usageCalibration: calibration },
      ).content[0]!.text,
    );
  const cost = inspect('cost');
  expect(cost).toMatchObject({
    context: 'cost',
    requests: 2,
    cost: { total: 0.0012 },
  });
  expect(JSON.stringify(cost)).not.toContain('private');
  const calibrationView = inspect('calibration');
  expect(calibrationView).toMatchObject({
    context: 'calibration',
    calibrationRoutes: 1,
    calibrationSamples: 2,
  });
  expect(calibrationView.items[0]).toMatchObject({
    model: 'one',
    samples: 2,
    biasTokens: 30,
    biasPercent: 25,
  });
  expect(JSON.stringify(calibrationView)).not.toContain('gateway.invalid');
});

it('reports cached tool definition calibration rows in the calibration view', async () => {
  await preloadPi();
  const tools = [
    { name: 'search', description: 'Find text', parameters: { type: 'object', properties: {} } },
  ] as never;
  const toolCalibration = new ToolCalibration();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) =>
      Response.json({ input_tokens: String(options?.body).includes('search') ? 240 : 10 }),
    ),
  );
  await toolCalibration.refresh(
    { id: 'one', provider: 'local', api: 'anthropic-messages', baseUrl: 'https://example.com' },
    tools,
    async () => 'test',
  );
  vi.unstubAllGlobals();
  const view = JSON.parse(
    inspectProjection(
      { context: 'calibration' },
      [],
      [],
      model,
      estimateTokens,
      getCurrentSystemMessage,
      {
        calibration: toolCalibration,
      },
    ).content[0]!.text,
  );
  expect(view).toMatchObject({
    context: 'calibration',
    calibrationRoutes: 0,
    calibrationSamples: 0,
    toolCalibrations: 1,
    toolCalibrationReady: 1,
    toolCalibrationTokens: 230,
  });
  expect(view.items[0]).toMatchObject({
    kind: 'tool',
    provider: 'local',
    api: 'anthropic-messages',
    model: 'one',
    tools: 1,
    state: 'ready',
    tokens: 230,
  });
});
