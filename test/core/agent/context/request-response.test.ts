import type { AssistantMessage } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import {
  compareResponses,
  summarizeResponse,
} from '../../../../src/core/agent/context/request-response';

function message(content: unknown[], extra: Record<string, unknown> = {}): AssistantMessage {
  return {
    role: 'assistant',
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-test',
    timestamp: 0,
    stopReason: 'toolUse',
    content,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    ...extra,
  } as AssistantMessage;
}

describe('response summary', () => {
  it('summarizes content structurally without exposing reply text or arguments', () => {
    const response = summarizeResponse(
      message(
        [
          { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'sig' },
          { type: 'text', text: 'secret reply text' },
          {
            type: 'toolCall',
            id: 'call-1',
            name: 'read',
            arguments: { path: '/private/file.txt' },
            thoughtSignature: 'call-sig',
          },
        ],
        { stopReason: 'toolUse' },
      ),
    );
    expect(response).toMatchObject({
      outcome: 'tool_use',
      stopReason: 'toolUse',
      provider: 'anthropic',
      api: 'anthropic-messages',
      model: 'claude-test',
      blocks: { text: 1, thinking: 1, toolCall: 1, other: 0 },
      signed: true,
    });
    expect(response.textBytes).toBe('secret reply text'.length);
    expect(response.thinkingBytes).toBe('private reasoning'.length);
    expect(response.toolCalls).toEqual([
      expect.objectContaining({ id: 'call-1', name: 'read', signed: true }),
    ]);
    expect(response.toolCalls[0]!.argumentBytes).toBeGreaterThan(0);
    expect(response.toolCalls[0]!.argumentDigest).not.toContain('private');
    const serialized = JSON.stringify(response);
    expect(serialized).not.toMatch(/secret reply|private reasoning|private\/file/);
  });

  it('detects response changes and classifies errors', () => {
    const previous = summarizeResponse(
      message([
        { type: 'text', text: 'first' },
        { type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'a' } },
      ]),
    );
    const current = summarizeResponse(
      message(
        [
          { type: 'text', text: 'second response' },
          { type: 'toolCall', id: 'a', name: 'write', arguments: { path: 'a' } },
          { type: 'toolCall', id: 'b', name: 'search', arguments: { query: 'b' } },
        ],
        { stopReason: 'stop' },
      ),
    );
    const diff = compareResponses(previous, current);
    expect(diff).toMatchObject({
      changed: true,
      outcomeChanged: { before: 'tool_use', after: 'stop' },
      stopReasonChanged: { before: 'toolUse', after: 'stop' },
      toolNamesAdded: ['write', 'search'],
      toolNamesRemoved: ['read'],
      toolCallsChanged: true,
      textChanged: true,
      blocksChanged: true,
    });
    expect(compareResponses(previous, previous).changed).toBe(false);
    const sameLength = summarizeResponse(message([{ type: 'text', text: 'other' }]));
    const original = summarizeResponse(message([{ type: 'text', text: 'first' }]));
    expect(compareResponses(original, sameLength)).toMatchObject({
      changed: true,
      textChanged: true,
    });
    const sameThinkingLength = summarizeResponse(
      message([{ type: 'thinking', thinking: 'plan b', thinkingSignature: 'sig' }]),
    );
    const originalThinking = summarizeResponse(
      message([{ type: 'thinking', thinking: 'plan a', thinkingSignature: 'sig' }]),
    );
    expect(compareResponses(originalThinking, sameThinkingLength)).toMatchObject({
      changed: true,
      thinkingChanged: true,
    });
    const error = summarizeResponse(
      message([], { stopReason: 'error', errorMessage: 'provider failed with secret detail' }),
    );
    expect(error).toMatchObject({ outcome: 'error', blocks: { other: 0 } });
    expect(error.errorBytes).toBeGreaterThan(0);
    expect(JSON.stringify(error)).not.toContain('secret detail');
    expect(summarizeResponse(message([], { stopReason: 'weird' })).outcome).toBe('unknown');
  });
});
