import { beforeAll, expect, it } from 'vitest';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hostPorts } from '../../../../src/core/ports';
import { summaryRequests } from '../../../../src/core/agent/context/summary-request';
import { budgetResults } from '../../../../src/core/agent/context/result-budget';
import { planCompaction } from '../../../../src/core/agent/context/compaction-plan';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';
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

it('keeps a low-cost tool result intact while fitting dense output of equal byte length', () => {
  const result = (text: string): AgentMessage => ({
    role: 'toolResult',
    toolName: 'command',
    toolCallId: 'id',
    timestamp: 1,
    isError: false,
    content: [{ type: 'text', text }],
  });
  const light = result('a'.repeat(12000));
  const dense = result('1x.'.repeat(4000));
  const saved = structuredClone(dense);
  expect(budgetResults([light], 4096, model.id).messages[0]).toBe(light);
  const fitted = budgetResults([dense], 4096, model.id).messages[0]!;
  expect(messageTokens(fitted, estimateTokens)).toBeLessThanOrEqual(2048);
  expect(dense).toEqual(saved);
});

it('fits the serialized summary and split prefix independently and keeps compressible previous decisions', () => {
  const pi = requirePiSync();
  const counter = hostPorts().tokenizer.counter(model.id)!;
  const user = (content: string): AgentMessage => ({ role: 'user', timestamp: 1, content });
  const previousSummary = 'a'.repeat(12000);
  const history = [user('current request')];
  const prefix = [user('\u4e2d\u6587 42. '.repeat(6000))];
  const focus = 'retain the current request';
  const request = summaryRequests(
    { messagesToSummarize: history, turnPrefixMessages: prefix, previousSummary },
    4096,
    focus,
    model.id,
  )!;
  expect(request.previousSummary).toBe(previousSummary);
  expect(request.messagesToSummarize).toEqual(history);
  const cost = (messages: AgentMessage[]) =>
    counter.count(pi.serializeConversation(pi.convertToLlm(messages)));
  expect(
    cost(request.messagesToSummarize) + counter.count(previousSummary) + counter.count(focus),
  ).toBeLessThanOrEqual(3072);
  expect(cost(request.turnPrefixMessages) + counter.count(focus)).toBeLessThanOrEqual(3072);
  expect(cost(request.turnPrefixMessages)).toBeGreaterThan(512);
});

it('declines a character-based threshold trigger when the next request fits without losing history', async () => {
  const manager = requirePiSync().SessionManager.inMemory();
  const first = { role: 'user' as const, timestamp: 1, content: 'a'.repeat(20000) };
  manager.appendMessage(first);
  const keep = manager.appendMessage({ role: 'user', timestamp: 2, content: 'continue' });
  const plan = await planCompaction(
    {
      type: 'session_before_compact',
      reason: 'threshold',
      willRetry: false,
      signal: new AbortController().signal,
      branchEntries: manager.getBranch(),
      preparation: {
        messagesToSummarize: [first],
        turnPrefixMessages: [],
        firstKeptEntryId: keep,
        isSplitTurn: false,
        tokensBefore: 5002,
        settings: { enabled: true, keepRecentTokens: 1024, reserveTokens: 4096 },
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      },
    },
    { ...model, contextWindow: 8192 },
    estimateTokens,
  );
  expect(plan.kind).toBe('cancel');
});
