import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
import { estimateRequestUsage } from '../../../../src/core/agent/context/context-usage';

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
