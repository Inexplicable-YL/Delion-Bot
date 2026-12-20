import { SignedHistory } from '../../../../src/core/agent/stream/signed-history';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { fitHistoryWindow } from '../../../../src/core/agent/context/history-window';
import { budgetResults, shortenedResult } from '../../../../src/core/agent/context/result-budget';
import { resultRef } from '../../../../src/core/agent/context/result-history';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
import {
  requestProjection,
  estimateRequestUsage,
} from '../../../../src/core/agent/context/context-usage';

function batch(id: string, size: number, failed = false): AgentMessage[] {
  return [
    {
      role: 'assistant',
      model: 'test',
      provider: 'local',
      api: 'openai-completions',
      timestamp: 1,
      stopReason: 'toolUse',
      content: [
        {
          type: 'toolCall',
          name: 'write',
          id,
          arguments: { path: id + '.ts', content: 'a'.repeat(size) },
        },
      ],
      usage: {
        input: 100,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 150,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
    {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'write',
      timestamp: 2,
      isError: failed,
      content: [{ type: 'text', text: 'recorded' }],
    },
  ];
}

it('reclaims old successful writes under pressure without moving subsequent small calls or altering saved arguments', () => {
  const first = batch('first', 3000);
  const second = batch('second', 2000);
  const source = [...first, ...second];
  const saved = structuredClone(source);
  const request = prepareRequestHistory(source, 4096);
  expect(request.messages[0]).toMatchObject({
    content: [{ id: 'first', name: 'write', arguments: { path: 'first.ts' } }],
  });
  expect(JSON.stringify(request.messages[0]).length).toBeLessThan(1024);
  expect(request.messages.slice(1)).toEqual(source.slice(1));
  expect(source).toEqual(saved);
  expect(
    prepareRequestHistory([...source, ...batch('third', 1050)], 4096).messages.slice(0, 4),
  ).toEqual(request.messages);
  expect(prepareRequestHistory(saved, 128000).messages).toEqual(source);
});

it('retains failed writes and signed assistant history even when successful writes need shortening', () => {
  const failed = batch('failed', 10000, true);
  const signed = batch('signed', 10000);
  const message = signed[0]!;
  if (message.role !== 'assistant') throw Error('missing call');
  message.content.unshift({ type: 'thinking', thinking: '', thinkingSignature: 'signature' });
  const history = [...failed, ...signed, ...batch('success', 20000)];
  const projected = prepareRequestHistory(history, 4096);
  expect(projected.messages.slice(0, 4)).toEqual([...failed, ...signed]);
  expect(projected.messages[4]).not.toEqual(history[4]);
});

it('recounts changed arguments and accepts the first subsequent usage measurement', async () => {
  const model = { id: 'test', provider: 'local' };
  const history = [...batch('first', 3000), ...batch('second', 2000)];
  const before = prepareRequestHistory(history, 4096);
  expect(
    (await estimateRequestUsage(before.messages, model, () => 10, [], before.rewrittenAt)).reported,
  ).toBe(0);
  const after = prepareRequestHistory([...history, ...batch('small', 100)], 4096);
  expect(
    (await estimateRequestUsage(after.messages, model, () => 10, [], after.rewrittenAt)).reported,
  ).toBe(150);
});

it('projects parallel completed edits without replacing the failed sibling or reordering results', () => {
  const [assistant] = batch('write', 6000);
  if (assistant?.role !== 'assistant') throw Error('missing call');
  assistant.content.push(
    {
      type: 'toolCall',
      id: 'edit',
      name: 'edit',
      arguments: { path: 'parser.ts', edits: [{ oldText: 'old', newText: 'x'.repeat(12000) }] },
    },
    { type: 'toolCall', id: 'script', name: 'run_code', arguments: { code: 'x'.repeat(12000) } },
  );
  const results = [
    ['edit', 'edit'],
    ['script', 'run_code'],
    ['write', 'write'],
  ].map(([id, name]) => ({
    role: 'toolResult' as const,
    toolCallId: id!,
    toolName: name!,
    timestamp: 2,
    isError: id === 'script',
    content: [{ type: 'text' as const, text: 'status' }],
  }));
  const original = structuredClone(assistant);
  const projected = prepareRequestHistory([assistant, ...results], 4096);
  const first = projected.messages[0];
  if (first?.role !== 'assistant') throw Error('lost assistant');
  expect(first.content[2]).toEqual(original.content[2]);
  expect(JSON.stringify(first.content.slice(0, 2)).length).toBeLessThan(1024);
  expect(first.content[1]).toMatchObject({ id: 'edit', arguments: { path: 'parser.ts' } });
  expect(projected.messages.slice(1)).toEqual(results);
  expect(assistant).toEqual(original);
});

it.each(['nonzero', 'unfinished', 'error'] as const)(
  'retains original program input when a returned child had a %s outcome',
  (kind) => {
    const [assistant, result] = batch('program', 0);
    if (assistant?.role !== 'assistant' || result?.role !== 'toolResult')
      throw Error('missing exchange');
    const code = 'x'.repeat(12000);
    assistant.content = [
      { type: 'toolCall', id: 'program', name: 'run_code', arguments: { code } },
    ];
    result.toolName = 'run_code';
    result.nestedCalls = {
      complete: true,
      calls: [
        { id: 'ok', name: 'read', status: 'ok' },
        { id: 'build', name: 'command', status: kind === 'nonzero' ? 'ok' : kind },
      ],
    };
    result.details =
      kind === 'nonzero' ? { executionFacts: { build: { command: { exitCode: 2 } } } } : {};
    result.content = [{ type: 'text', text: 'long'.repeat(1000) }];
    const source = [assistant, result, ...batch('success', 12000)];
    const projected = prepareRequestHistory(source, 4096);
    expect(projected.messages[0]).toEqual(assistant);
    expect(projected.messages[2]).not.toEqual(source[2]);
    const preview = shortenedResult(result, 256).content[0]!;
    if (preview.type !== 'text') throw Error('missing text');
    expect(Buffer.byteLength(preview.text)).toBeLessThanOrEqual(256);
    expect(preview.text).toContain(resultRef(result));
    expect(preview.text).toContain('callOffset 1');
    const compact = shortenedResult(result, 128).content[0]!;
    if (compact.type !== 'text') throw Error('missing reference');
    expect(compact.text).toContain(resultRef(result));
  },
);

it('protects a nonzero command result ahead of routine output in both history budgets', () => {
  const command = (id: string, exitCode: number, length: number) => ({
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: id,
    timestamp: 1,
    isError: false,
    details: { command: { exitCode } },
    content: [{ type: 'text' as const, text: id.repeat(length) }],
  });
  const failed = command('x', 1, 3000);
  const normal = command('a', 0, 4200);
  const last = command('z', 0, 1100);
  const source = [failed, normal, last];
  const projected = budgetResults(source, 4096).messages;
  expect(projected[0]).toBe(failed);
  expect(projected[1]).not.toBe(normal);
  expect(budgetResults([...source, command('y', 0, 40)], 4096).messages.slice(0, 3)).toEqual(
    projected,
  );
  const fitted = fitHistoryWindow(
    source,
    8000,
    (message) =>
      message.role === 'toolResult'
        ? message.content.reduce(
            (total, block) => total + (block.type === 'text' ? block.text.length : 0),
            0,
          )
        : 0,
    getCurrentSystemMessage,
  );
  expect(fitted.tokens).toBeLessThanOrEqual(8000);
  expect(fitted.messages[0]).toBe(failed);
  expect(fitted.messages[1]).not.toBe(normal);
  expect(fitted.messages[2]).toBe(last);
});

it('budgets only replayable reasoning and arguments when moving a signed call to another model', () => {
  const history = batch('record', 8000);
  const assistant = history[0];
  if (assistant?.role !== 'assistant') throw Error('missing call');
  const call = assistant.content[0];
  if (call?.type !== 'toolCall') throw Error('missing tool');
  call.thoughtSignature = 'bound';
  assistant.content.unshift({
    type: 'thinking',
    thinking: 'private'.repeat(3000),
    thinkingSignature: 'signed',
  });
  const saved = structuredClone(history);
  const prepare = (id: string) =>
    prepareRequestHistory(history, 4096, {
      model: { id, provider: 'local' },
      inputLimit: 2048,
      estimate: () => 100,
    }).messages;
  const switched = prepare('other');
  expect(switched[0]).toMatchObject({ content: [{ type: 'toolCall', id: 'record' }] });
  expect(JSON.stringify(switched[0])).not.toContain('thoughtSignature');
  expect(JSON.stringify(switched[0]).length).toBeLessThan(1024);
  expect(switched[1]).toEqual(history[1]);
  expect(prepare('test')).toEqual(saved);
  expect(history).toEqual(saved);
});

it('keeps prefix-bound history stable under pressure and removes displaced signatures on the wire', () => {
  const model = {
    id: 'test',
    provider: 'local',
    api: 'anthropic-messages',
    contextWindow: 4096,
    maxTokens: 1024,
    baseUrl: 'https://example.com',
  };
  const initial = batch('initial', 20000);
  const reply = batch('signed', 2)[0]!;
  if (reply.role !== 'assistant') throw new Error();
  reply.api = 'anthropic-messages';
  reply.content.unshift({ type: 'thinking', thinking: 'private', thinkingSignature: 'signature' });
  const history = [...initial, reply, ...batch('signed', 2).slice(1)];
  const projection = requestProjection(history, model, () => 3000, getCurrentSystemMessage);
  expect(projection.fit(projection.prepared).messages).toEqual(history);
  const binding = new SignedHistory();
  const first = { role: 'user' as const, content: 'first', timestamp: 1 };
  binding.prepare(model, [first], [first]).remember?.(reply);
  expect(binding.prepare(model, [first, reply], [first, reply]).messages[1]).toEqual(reply);
  const changed = [{ ...first, content: 'edited' }, reply];
  expect(binding.prepare(model, changed, changed).messages[1]?.content).toEqual(
    reply.content.slice(1),
  );
  expect(reply.content).toHaveLength(2);
});
