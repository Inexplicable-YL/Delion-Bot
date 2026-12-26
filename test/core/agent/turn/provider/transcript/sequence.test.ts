import { expect, it } from 'vitest';
import { prepareTranscript } from '../../../../../../src/core/agent/turn/provider/transcript/transaction';
const calls = ['a', 'b'].map((id) => ({
  id,
  type: 'function',
  function: { name: 'read', arguments: '{}' },
}));
const assistant = { role: 'assistant', tool_calls: calls };
const user = { role: 'user', content: 'next' };
const [a, b] = calls.map(({ id }) => ({
  role: 'tool',
  tool_call_id: id,
  name: 'read',
  content: 'value',
}));
it('repairs only complete unambiguous groups and preserves relative result order', () => {
  const payload = { messages: [assistant, user, b, a] };
  const fixed = prepareTranscript('openai-completions', payload);
  expect(fixed).toEqual({ messages: [assistant, b, a, user] });
  expect(payload.messages[1]).toBe(user);
  expect(prepareTranscript('openai-completions', fixed)).toBeUndefined();
  for (const messages of [
    [assistant, user, b],
    [assistant, user, b, b],
    [assistant, user, b, a, b],
    [assistant, user, { role: 'system' }, b, a],
    [assistant, { ...user, cache_control: {} }, a, b],
  ])
    expect(prepareTranscript('openai-completions', { messages })).toBeUndefined();
});
it('leaves stored responses, partial and mismatched exchanges alone', () => {
  const call = { type: 'function_call', call_id: 'call', name: 'read', arguments: '{}' };
  const result = { type: 'function_call_output', call_id: 'call', output: 'ok' };
  const input = [call, user, result];
  expect(prepareTranscript('openai-responses', { input })).toEqual({ input: [call, result, user] });
  for (const value of [
    { input, previous_response_id: 'a' },
    { input: [{ ...call, id: 'a' }, user, result] },
    { input: [call, user, { ...result, type: 'custom_tool_call_output' }] },
  ])
    expect(prepareTranscript('openai-responses', value)).toBeUndefined();
});
