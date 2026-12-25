import { it, expect } from 'vitest';
import { NativeTranscript } from '../../../../../../src/core/agent/turn/provider/wire/transcript';
import type { AssistantMessage } from '@earendil-works/pi-ai';
const reply: AssistantMessage = {
  role: 'assistant',
  api: 'openai-completions',
  provider: 'test',
  model: 'hidden-name',
  timestamp: 1,
  content: [
    {
      type: 'toolCall',
      id: 'private-id',
      name: 'private-tool',
      arguments: { key: 'private-value' },
    },
  ],
  stopReason: 'toolUse',
  usage: {
    input: 10,
    output: 4,
    cacheRead: 2,
    cacheWrite: 0,
    totalTokens: 16,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
};
it('observes fragmented calls, choice selection and usage-only trailers without retaining data', () => {
  const native = new NativeTranscript('openai-completions');
  native.observe({
    choices: [
      { index: 1, delta: { content: 'choice-secret' } },
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id: 'private-id', function: { name: 'private-tool', arguments: '{' } },
          ],
        },
      },
    ],
  });
  native.observe({
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] },
        finish_reason: 'tool_calls',
      },
    ],
  });
  native.observe({
    choices: [],
    usage: {
      prompt_tokens: 12,
      completion_tokens: 4,
      prompt_tokens_details: { cached_tokens: 2 },
      total_tokens: 16,
    },
  });
  const info = native.finish(reply);
  expect(info).toMatchObject({
    shape: { text: 0, tools: 1, finish: true },
    toolCountMismatch: false,
    usage: { totalDelta: 0 },
    stream: {
      fragmentBytes: { tools: 2 },
      reconciliation: { matched: 1 },
      termination: { reason: 'tools', conflict: false },
    },
  });
  expect(JSON.stringify(info)).not.toMatch(/private|choice-secret|hidden/);
});
it('reconciles message blocks including late fragments and cache usage', () => {
  const native = new NativeTranscript('anthropic-messages');
  native.observe({
    type: 'message_start',
    message: { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 2 } },
  });
  native.observe({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'private-id', name: 'wrong' },
  });
  const part = {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{}' },
  };
  native.observe(part);
  native.observe({ type: 'content_block_stop', index: 0 });
  native.observe(part);
  native.observe({
    type: 'message_delta',
    delta: { stop_reason: 'tool_use' },
    usage: { output_tokens: 4 },
  });
  native.observe({ type: 'message_stop' });
  expect(native.finish(reply)).toMatchObject({
    usage: { totalDelta: 0 },
    stream: { issues: { lateDelta: 1 }, reconciliation: { renamed: 1 }, open: 0, fragments: 1 },
  });
});
it('uses completed output as authoritative while retaining a count of missing streamed calls', () => {
  const native = new NativeTranscript('openai-responses');
  native.observe({
    type: 'response.output_item.added',
    output_index: 0,
    item: { type: 'function_call', call_id: 'private-id', name: 'private-tool' },
  });
  native.observe({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}' });
  native.observe({ type: 'response.output_item.done', output_index: 0 });
  native.observe({ type: 'response.completed', response: { status: 'completed', output: [] } });
  expect(native.finish(reply)).toMatchObject({
    toolCountMismatch: true,
    shape: { tools: 0 },
    stream: { observed: { tools: 1 }, reconciliation: { toolDelta: -1 } },
  });
});
it('does not invoke getters or publish arbitrary terminal reasons', () => {
  let read = false;
  const native = new NativeTranscript('openai-completions');
  native.observe({
    get choices() {
      read = true;
      throw Error('unreachable');
    },
  });
  native.observe({ choices: [{ delta: {}, finish_reason: 'private-secret' }] });
  const result = native.finish(reply);
  expect(read).toBe(false);
  expect(result.stream.termination.reason).toBe('unknown');
  expect(JSON.stringify(result)).not.toContain('private');
});
