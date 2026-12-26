import { it, expect, vi } from 'vitest';
import { inspectExchanges } from '../../../../../../src/core/agent/turn/provider/transcript/exchanges';
import {
  prepareTranscript,
  wireStamp,
} from '../../../../../../src/core/agent/turn/provider/transcript/transaction';
const toolUse = (id: string) => ({ type: 'tool_use', id, name: 'read', input: {} });
const result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'very private' });
const text = { type: 'text', text: 'next request' };
const request = (...content: unknown[]) => ({
  messages: [
    { role: 'assistant', content: [toolUse('a'), toolUse('b')] },
    { role: 'user', content },
  ],
});
it('repairs complete mixed result batches without mutating any earlier request', () => {
  const original = request(text, result('b'), result('a'));
  const fixed = prepareTranscript('anthropic-messages', original);
  expect(fixed).toEqual(request(result('b'), result('a'), text));
  expect(original.messages[1]!.content[0]).toBe(text);
  expect(prepareTranscript('anthropic-messages', fixed)).toBeUndefined();
  expect(prepareTranscript('openai-completions', original)).toBeUndefined();
  const report = inspectExchanges(fixed, 'anthropic-messages');
  expect(report).toMatchObject({
    parallel: 1,
    peakParallel: 2,
    unresolved: 0,
    orphans: 0,
    reordered: 1,
  });
  expect(JSON.stringify(report)).not.toContain('private');
});
it('never guesses missing outputs, changes cache anchors or migrates ambiguous results', () => {
  for (const input of [
    request(text, result('a')),
    request(text, result('a'), result('a')),
    request({ ...text, cache_control: { type: 'ephemeral' } }, result('a'), result('b')),
    request(text, result('a'), result('c')),
  ])
    expect(prepareTranscript('anthropic-messages', input)).toBeUndefined();
});
it('tracks parallel generative calls with no ids and flags a missing partner', () => {
  const call = { functionCall: { name: 'file' } };
  const output = { functionResponse: { name: 'file' } };
  expect(
    inspectExchanges(
      { contents: [{ parts: [call, call] }, { parts: [output, output, output] }] },
      'google-generative-ai',
    ),
  ).toMatchObject({ calls: 2, results: 3, unresolved: 0, orphans: 1, missingIds: 0 });
});
it('detects reused response ids and mismatched tool names in chat history', () => {
  const input = [
    { type: 'function_call', call_id: 'x', name: 'read' },
    { type: 'function_call_output', call_id: 'x' },
    { type: 'function_call_output', call_id: 'x' },
  ];
  expect(inspectExchanges({ input }, 'openai-responses')).toMatchObject({
    duplicates: 1,
    orphans: 1,
  });
  const messages = [
    { role: 'assistant', tool_calls: [{ id: 'x', function: { name: 'read' } }] },
    { role: 'tool', name: 'write', tool_call_id: 'x' },
  ];
  expect(inspectExchanges({ messages }, 'openai-completions')).toMatchObject({ mismatches: 1 });
});
it('recognizes in-place changes and skips accessors while checking upload ownership', () => {
  const payload = request(text, result('a'), result('b'));
  const before = wireStamp(payload);
  expect(before).toBeDefined();
  payload.messages[1]!.content.push(text);
  expect(wireStamp(payload)).not.toBe(before);
  const get = vi.fn();
  Object.defineProperty(payload, 'secret', { enumerable: true, get });
  expect(wireStamp(payload)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
});
