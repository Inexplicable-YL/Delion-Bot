import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { fitHistoryWindow } from '../../../../src/core/agent/context/history-window';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import {
  estimateRequestUsage,
  messageTokens,
} from '../../../../src/core/agent/context/context-usage';
import { projectPreviousModel } from '../../../../src/core/agent/context/model-switch';
import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
import { resultRef } from '../../../../src/core/agent/context/result-history';

const old = { provider: 'local', id: 'large', api: 'openai-completions' as const };
const target = { ...old, id: 'small' };
const estimate = (message: AgentMessage) => messageTokens(message, estimateTokens);
function exchange(index: number, model = old, failed = false) {
  const id = 'check-' + index;
  const assistant: Extract<AgentMessage, { role: 'assistant' }> = {
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: index * 2,
    content: [{ type: 'toolCall', name: 'command', id, arguments: { command: 'check' } }],
    stopReason: 'toolUse',
    usage: {
      input: 1200,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1220,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const result: Extract<AgentMessage, { role: 'toolResult' }> = {
    role: 'toolResult',
    toolName: 'command',
    toolCallId: id,
    timestamp: index * 2 + 1,
    isError: false,
    details: { command: { exitCode: failed ? 2 : 0 } },
    content: [{ type: 'text', text: 'a'.repeat(1600) }],
  };
  return [assistant, result] as const;
}
const user: AgentMessage = { role: 'user', content: 'latest user constraint', timestamp: 100 };

it('reclaims older output before the last five rounds and keeps the projected prefix stable after the target responds', async () => {
  const rounds = Array.from({ length: 7 }, (_, i) => exchange(i));
  const source = [...rounds.flat(), user];
  const saved = structuredClone(source);
  const prepare = (messages: AgentMessage[]) =>
    prepareRequestHistory(messages, 8192, { model: target, inputLimit: 4096, estimate });
  const first = prepare(source);
  expect(first.messages[1]).not.toEqual(source[1]);
  expect(JSON.stringify(first.messages[1])).toContain(resultRef(rounds[0]![1]));
  expect(first.messages.slice(4)).toEqual(source.slice(4));
  expect(source).toEqual(saved);
  const extended = prepare([...source, ...exchange(101, target), user]);
  expect(extended.messages.slice(0, source.length)).toEqual(first.messages);
  expect(
    (await estimateRequestUsage(first.messages, target, estimate, [], first.rewrittenAt)).reported,
  ).toBe(0);
  expect(
    (await estimateRequestUsage(extended.messages, target, estimate, [], extended.rewrittenAt))
      .reported,
  ).toBe(1220);
});

it('limits switch decisions to the active history segment and excludes user text and aborted model attempts', () => {
  const source = Array.from({ length: 7 }, (_, i) => exchange(i)).flat();
  expect(projectPreviousModel(source, old, 4096, estimate)).toBe(source);
  expect(projectPreviousModel(source, target, 128000, estimate)).toBe(source);
  const [aborted] = exchange(8, target);
  const same: AgentMessage[] = [...source, { ...aborted, stopReason: 'aborted' }];
  expect(projectPreviousModel(same, old, 4096, estimate)).toBe(same);
  const cut: AgentMessage[] = [
    ...source,
    { role: 'branchSummary', fromId: 'old', summary: 'earlier', timestamp: 30 },
    ...exchange(9),
    { ...user, content: 'x'.repeat(50000) },
  ];
  expect(projectPreviousModel(cut, target, 4096, estimate)).toBe(cut);
  expect(
    projectPreviousModel(source, { ...old, api: 'anthropic-messages' }, 4096, estimate),
  ).not.toBe(source);
});

it('keeps diagnostic output ahead of ordinary results and preserves signed calls while shrinking unrelated results', () => {
  const [call, failure] = exchange(0, old, true);
  const source = [call, failure, ...Array.from({ length: 6 }, (_, i) => exchange(i + 1)).flat()];
  const output = projectPreviousModel(source, target, 4096, estimate);
  expect(output[1]).toBe(failure);
  expect(output[3]).not.toBe(source[3]);
  const signed = exchange(8, target);
  signed[0].content.unshift({ type: 'thinking', thinking: '', thinkingSignature: 'signed' });
  const returning = [...signed, ...source, ...exchange(9, target)];
  const projected = projectPreviousModel(returning, target, 4096, estimate);
  expect(projected[0]).toBe(signed[0]);
  expect(projected[5]).not.toBe(returning[5]);
});

function screenshot(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  bytes.write('89504e470d0a1a0a0000000d49484452', 0, 'hex');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { type: 'image' as const, mimeType: 'image/png', data: bytes.toString('base64') };
}

it('reclaims an old screenshot before diagnostic text and preserves the current attachment across model follow-ups', () => {
  const [call, result] = exchange(0, old, true);
  const oldImage = screenshot(1920, 1080);
  result.content.push(oldImage);
  const attachment: AgentMessage = { role: 'user', content: [screenshot(512, 512)], timestamp: 0 };
  const current: AgentMessage = { role: 'user', content: [screenshot(2048, 2048)], timestamp: 9 };
  const source = [attachment, call, result, current];
  const saved = structuredClone(source);
  const next = { ...target, input: ['image', 'text'] };
  const projected = projectPreviousModel(source, next, 4096, estimate);
  expect(projected[0]).toBe(attachment);
  expect(projected[2]).toMatchObject({ content: [result.content[0], { type: 'text' }] });
  expect(JSON.stringify(projected[2])).toContain('1920x1080');
  expect(projected[3]).toBe(current);
  expect(
    projectPreviousModel([...source, ...exchange(10, target)], next, 4096, estimate).slice(
      0,
      source.length,
    ),
  ).toEqual(projected);
  expect(source).toEqual(saved);
});

it('removes historical image costs on a text-only switch without charging user wording or removing saved attachments', () => {
  const [call, result] = exchange(0);
  const image = screenshot(1400, 1400);
  result.content.push(image);
  const wording = { type: 'text' as const, text: 'user'.repeat(2500) };
  const prior: AgentMessage = { role: 'user', content: [wording, image], timestamp: 0 };
  const source = [prior, call, result, user];
  const projected = projectPreviousModel(source, { ...target, input: ['text'] }, 128000, estimate);
  expect(projected[0]).toMatchObject({ content: [wording, { type: 'text' }] });
  expect(projected[2]).toMatchObject({ content: [result.content[0], { type: 'text' }] });
  expect(JSON.stringify(projected)).not.toContain(image.data);
  expect(
    projectPreviousModel(source, { ...target, input: ['text', 'image'] }, 128000, estimate),
  ).toBe(source);
});

it('does not reintroduce omitted media when the same result also needs a text preview', () => {
  const [call, result] = exchange(0);
  const image = screenshot(2048, 2048);
  result.content = [image, { type: 'text', text: 'large'.repeat(5000) }];
  const projected = projectPreviousModel([call, result, user], target, 4096, estimate);
  expect(JSON.stringify(projected[1])).not.toContain(image.data);
  expect(JSON.stringify(projected[1])).toContain(resultRef(result));
  expect(JSON.stringify(projected[1]).length).toBeLessThan(1200);
});

it('reuses repeated successful evidence without rewriting its source or hiding errors', () => {
  const original = 'stable line\n'.repeat(500);
  const round = (index: number, text: string, failed = false): ReturnType<typeof exchange> => {
    const [assistant, result] = exchange(index, old, failed);
    return [assistant, { ...result, content: [{ type: 'text', text }] }];
  };
  const initial = round(1, original);
  const repeated = round(2, original);
  const changed = round(3, original.slice(0, 3000) + 'changed\n' + original.slice(3000));
  const failed = round(4, original, true);
  const history = [...initial, ...repeated, ...changed, ...failed];
  const prepared = prepareRequestHistory(history, 128000);
  expect(prepared.messages[1]).toBe(initial[1]);
  expect(JSON.stringify(prepared.messages[3])).toContain(resultRef(initial[1]));
  expect(JSON.stringify(prepared.messages[3])).toContain(resultRef(repeated[1]));
  expect(JSON.stringify(prepared.messages[5])).toContain('changed');
  expect(JSON.stringify(prepared.messages[5]).length).toBeLessThan(original.length / 2);
  expect(prepared.messages[7]).toBe(failed[1]);
  expect(repeated[1].content[0]).toMatchObject({ text: original });
  const fresh = round(5, original);
  const extended = prepareRequestHistory([...history, user, ...fresh], 128000);
  expect(extended.messages.slice(0, history.length)).toEqual(prepared.messages);
  expect(extended.messages.at(-1)).toBe(fresh[1]);
});

it('retires complete schema groups while keeping pending fragments and fresh usage anchors', async () => {
  const page = (
    id: number,
    digest: string,
    nextSchemaOffset?: number,
  ): ReturnType<typeof exchange> => {
    const [assistant, result] = exchange(id);
    const name = 'tool_search';
    return [
      {
        ...assistant,
        content: [{ type: 'toolCall' as const, name, id: result.toolCallId, arguments: {} }],
      },
      {
        ...result,
        toolName: name,
        details: {
          connectorSchemas: [
            nextSchemaOffset
              ? { name: 'mcp_test', digest, nextSchemaOffset }
              : { name: 'mcp_test', digest },
          ],
        },
        content: [{ type: 'text' as const, text: digest.repeat(3000) }],
      },
    ];
  };
  const pending = page(1, 'a', 3000);
  const complete = page(2, 'b');
  const active = page(3, 'c');
  const history = [...pending, ...complete, ...active];
  const projection = prepareRequestHistory(history, 8192);
  expect(projection.messages[1]).toBe(pending[1]);
  expect(projection.messages[3]).not.toEqual(complete[1]);
  expect(projection.messages[5]).toBe(active[1]);
  expect(
    (await estimateRequestUsage(projection.messages, old, estimate, [], projection.rewrittenAt))
      .reported,
  ).toBe(0);
});

it('reclaims complete old command rounds only after normal previews cannot fit', () => {
  const source = Array.from({ length: 9 }, (_, index) => {
    const [assistant, result] = exchange(index, old, index === 1);
    assistant.content = [
      {
        type: 'toolCall',
        name: 'command',
        id: result.toolCallId,
        arguments: { command: 'x'.repeat(2400) },
      },
    ];
    return [assistant, result];
  }).flat();
  const { messages, tokens } = fitHistoryWindow(source, 4096, estimate, getCurrentSystemMessage);
  expect(tokens).toBeLessThanOrEqual(4096);
  expect(messages).toContain(source[2]);
  expect(messages).toContain(source.at(-2));
  expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(
    messages.filter((m) => m.role === 'toolResult').length,
  );
  expect(source).toHaveLength(18);
});

it('reuses matching read ranges while preserving changed text and continuation', () => {
  const lines = Array.from({ length: 150 }, (_, i) => 'record-' + i + ' ' + '🌍'.repeat(10) + '\n');
  const read = (index: number, offset: number, text: string, next: number) => {
    const [assistant, result] = exchange(index);
    const id = result.toolCallId;
    assistant.content = [{ type: 'toolCall', name: 'read', id, arguments: { path: 'a', offset } }];
    result.toolName = 'read';
    result.details = { next: { offset: next } };
    result.content = [
      {
        type: 'text',
        text: text + '\n\n[Pass {"offset":' + next + '} with the same path to continue reading.]',
      },
    ];
    return [assistant, result] as const;
  };
  const original = read(1, 1, lines.slice(0, 100).join(''), 101);
  const updated = lines.slice(10, 110);
  updated[45] = 'updated\n';
  const later = read(2, 11, updated.join(''), 111);
  const source = [...original, ...later];
  const prepared = prepareRequestHistory(source, 65536);
  const projection = JSON.stringify(prepared.messages[3]);
  expect(projection).toContain('updated');
  expect(projection).toContain('record-109');
  expect(projection).toContain(resultRef(original[1]));
  expect(projection).toContain(resultRef(later[1]));
  expect(projection).toContain('111');
  expect(projection.length).toBeLessThan(JSON.stringify(later[1]).length / 2);
  const next = prepareRequestHistory([...source, user, ...later], 65536);
  expect(next.messages.at(-1)).toEqual(later[1]);
});
