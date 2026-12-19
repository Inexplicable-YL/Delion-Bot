import { expect, it } from 'vitest';
import { RequestPrefixHistory } from '../../../../src/core/agent/stream/request-prefix-history';

const route = {
  id: 'model',
  provider: 'local',
  api: 'openai-completions' as const,
  baseUrl: 'https://example.invalid',
};

it('locates changes in provider payloads against the previous accepted call and only publishes counts', () => {
  const history = new RequestPrefixHistory();
  const capture = (payload: unknown, accepted = true) => {
    const call = history.attempt(route);
    call.capture(payload);
    return call.finish(accepted);
  };
  const first = {
    tools: [{ name: 'sensitive' }],
    instructions: 'private',
    input: [{ role: 'user', content: 'secret' }],
  };
  expect(capture(first)).toMatchObject({ relation: 'initial' });
  expect(capture({ ...first, tools: [] }, false)).toMatchObject({
    relation: 'diverged',
    area: 'tools',
  });
  expect(capture({ ...first, instructions: 'other' }, false)).toMatchObject({
    relation: 'diverged',
    area: 'system',
  });
  expect(capture(first)).toMatchObject({ relation: 'identical', sharedMessages: 1 });
  const added = { ...first, input: [...first.input, { role: 'assistant', content: 'reply' }] };
  const comparison = capture(added);
  expect(comparison).toMatchObject({
    relation: 'append',
    sharedMessages: 1,
    sharedBytes: Buffer.byteLength(JSON.stringify(first.input[0])),
  });
  expect(JSON.stringify(comparison)).not.toMatch(/sensitive|private|secret|reply/);
  expect(capture(first)).toMatchObject({
    relation: 'diverged',
    area: 'messages',
    sharedMessages: 1,
  });
});

it('starts a new comparison after an uncaptured success or route change', () => {
  const history = new RequestPrefixHistory();
  const first = history.attempt(route);
  first.capture({ contents: [{ parts: [{ text: 'start' }] }] });
  first.finish(true);
  const second = history.attempt({ ...route, baseUrl: 'https://other.invalid' });
  second.capture({ contents: [{ parts: [{ text: 'start' }] }] });
  expect(second.finish(true).relation).toBe('route_change');
  const missing = history.attempt(route);
  expect(missing.finish(true).relation).toBe('unavailable');
  const third = history.attempt(route);
  third.capture({ messages: [{ role: 'user', content: 'start' }] });
  expect(third.finish(true).relation).toBe('initial');
});
