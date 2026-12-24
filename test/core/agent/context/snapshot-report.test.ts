import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';
import { runtimeContextUpdate } from '../../../../src/core/agent/context/runtime-context';

const model = { id: 'one', provider: 'local', contextWindow: 32000, maxTokens: 4096 };

it('builds a combined context snapshot without exposing contents', async () => {
  await preloadPi();
  const runtime = runtimeContextUpdate(
    [],
    { goal: 'private goal text' },
    { tokens: 1000, window: 32000, inputLimit: 24000 },
  )!;
  const history = [
    runtime,
    { role: 'user', content: 'private user request', timestamp: 1 },
    {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'local',
      model: 'one',
      timestamp: 2,
      stopReason: 'stop',
      content: [{ type: 'text', text: 'private assistant response' }],
      usage: {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
  ] as AgentMessage[];
  const raw = inspectProjection(
    { context: 'snapshot' },
    [],
    history,
    model,
    estimateTokens,
    getCurrentSystemMessage,
  );
  const report = JSON.parse(raw.content[0]!.text);
  expect(report).toMatchObject({
    context: 'snapshot',
    overview: {
      window: 32000,
      inputLimit: 16000,
      integrity: { valid: true },
      advice: expect.any(String),
    },
    sections: { sectionCount: 1, topSections: [{ name: 'goal', source: 'runtime' }] },
    reminders: { reminderCount: 1, activeTypes: 1 },
    budget: { pressureUpdates: 1, requests: 1 },
    cost: { requests: 1 },
    calibration: { calibrationRoutes: 0, calibrationSamples: 0 },
    requests: { traceEntries: 0 },
    compaction: { storedCompactions: 0 },
    cache: { measured: 0 },
  });
  expect(JSON.stringify(report)).not.toMatch(/private goal|private user|private assistant/);
});
