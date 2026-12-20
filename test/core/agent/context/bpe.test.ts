import { beforeAll, expect, it } from 'vitest';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hostPorts } from '../../../../src/core/ports';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { messageTokens, requestProjection } from '../../../../src/core/agent/context/context-usage';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';

const model = { id: 'gpt-4o', provider: 'local', contextWindow: 32000, maxTokens: 4096 };
beforeAll(async () => {
  await Promise.all([preloadPi(), hostPorts().tokenizer.prepare(model.id)]);
});

it('measures the projected prompt and appends only new BPE costs to compatible provider usage', () => {
  const system: AgentMessage = {
    role: 'system',
    timestamp: 0,
    content: 'policy',
    sections: { skills: 'skill catalog' },
  };
  const user: AgentMessage = { role: 'user', timestamp: 1, content: '\u4e2d\u6587'.repeat(1000) };
  const reply: AgentMessage = {
    role: 'assistant',
    timestamp: 2,
    provider: model.provider,
    model: model.id,
    api: 'openai-completions',
    content: [{ type: 'text', text: 'done' }],
    stopReason: 'stop',
    usage: {
      input: 300,
      output: 20,
      cacheRead: 100,
      cacheWrite: 0,
      totalTokens: 420,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const tail: AgentMessage = { ...user, timestamp: 3, content: 'a'.repeat(8192) };
  const messages = [system, user, reply, tail];
  const projection = requestProjection(messages, model, estimateTokens, getCurrentSystemMessage);
  const fitted = projection.fit(projection.prepared);
  const usage = projection.measure(fitted, []);
  expect(usage).toEqual({ tokens: 1448, reported: 420, trailing: 1028 });
  expect(fitted.tokens).toBe(
    messages.reduce((sum, message) => sum + messageTokens(message, estimateTokens), 0),
  );
  const report = inspectProjection(
    { context: 'overview' },
    [],
    messages,
    model,
    estimateTokens,
    getCurrentSystemMessage,
  );
  expect(JSON.parse(report.content[0]!.text)).toMatchObject({
    textEstimator: 'o200k_base',
    projectedEstimate: fitted.tokens,
    used: usage.tokens,
  });
  const switched = requestProjection(
    messages,
    { ...model, id: 'other' },
    estimateTokens,
    getCurrentSystemMessage,
  );
  const rewritten = switched.fit(switched.prepared);
  expect(switched.measure(rewritten, [])).toMatchObject({ reported: 0, tokens: rewritten.tokens });
});
