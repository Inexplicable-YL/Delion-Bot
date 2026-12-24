import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { projectionIntegrity } from '../../../../src/core/agent/context/projection-integrity';

function assistant(content: unknown[], extra: Record<string, unknown> = {}): AgentMessage {
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-test',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'toolUse',
    timestamp: 0,
    ...extra,
  } as AgentMessage;
}

function user(content: unknown): AgentMessage {
  return { role: 'user', content, timestamp: 0 } as AgentMessage;
}

function result(toolCallId: string, toolName: string): AgentMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
    timestamp: 0,
  } as AgentMessage;
}

describe('projection integrity', () => {
  it('accepts matched tool calls and results', () => {
    const integrity = projectionIntegrity([
      user('read file'),
      assistant([{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }]),
      result('call-1', 'read'),
    ]);
    expect(integrity.valid).toBe(true);
    expect(integrity.violations).toEqual([]);
  });

  it('reports orphan, missing, duplicate, and mismatched tool results', () => {
    const integrity = projectionIntegrity([
      user('start'),
      assistant([
        { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
        { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
      ]),
      result('call-1', 'write'),
      result('call-2', 'read'),
      assistant([{ type: 'toolCall', id: 'call-3', name: 'search', arguments: {} }]),
      user('next'),
    ]);
    expect(integrity.valid).toBe(false);
    expect(integrity.violations).toEqual([
      { code: 'duplicate-tool-call-id', index: 1, toolCallId: 'call-1' },
      { code: 'tool-name-mismatch', index: 2, toolCallId: 'call-1' },
      { code: 'orphan-tool-result', index: 3, toolCallId: 'call-2' },
      { code: 'missing-tool-result', index: 5, toolCallId: 'call-3' },
    ]);
    expect(integrity.summary).toMatchObject({
      valid: false,
      violations: 4,
      codes: {
        'duplicate-tool-call-id': 1,
        'tool-name-mismatch': 1,
        'orphan-tool-result': 1,
        'missing-tool-result': 1,
      },
    });
  });

  it('detects trailing missing results, signed model mismatches, and image limits', () => {
    const integrity = projectionIntegrity(
      [
        assistant(
          [
            { type: 'thinking', thinking: 'plan', thinkingSignature: 'sig' },
            { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
          ],
          { provider: 'openai' },
        ),
        user([
          { type: 'image', data: 'abc', mimeType: 'image/png' },
          { type: 'image', data: 'def', mimeType: 'image/png' },
        ]),
      ],
      {
        model: { id: 'claude-test', provider: 'anthropic', api: 'anthropic-messages' },
        maxImagesPerMessage: 1,
      },
    );
    expect(integrity.violations).toEqual(
      expect.arrayContaining([
        { code: 'signed-block-mismatch', index: 0 },
        { code: 'image-limit-exceeded', index: 1, count: 2 },
        { code: 'missing-tool-result', index: 1, toolCallId: 'call-1' },
      ]),
    );
  });
});

it('reports projection integrity rows through the inspection view', async () => {
  const { getCurrentSystemMessage } = await import('@earendil-works/pi-ai');
  const { estimateTokens } = await import('@earendil-works/pi-coding-agent');
  const { preloadPi } = await import('../../../../src/core/agent/session/store');
  const { inspectProjection } =
    await import('../../../../src/core/agent/context/report/projection');
  await preloadPi();
  const model = {
    id: 'one',
    provider: 'local',
    contextWindow: 32000,
    maxTokens: 4096,
    inputLimits: { images: { maxPerMessage: 1 } },
  };
  const history = [
    user([
      { type: 'image', data: 'abc', mimeType: 'image/png' },
      { type: 'image', data: 'def', mimeType: 'image/png' },
    ]),
  ];
  const raw = inspectProjection(
    { context: 'integrity' },
    [],
    history,
    model,
    estimateTokens,
    getCurrentSystemMessage,
  );
  const report = JSON.parse(raw.content[0]!.text);
  expect(report).toMatchObject({
    context: 'integrity',
    valid: false,
    violations: 1,
    codes: { 'image-limit-exceeded': 1 },
    items: [{ code: 'image-limit-exceeded', index: 0, count: 2 }],
  });
});
