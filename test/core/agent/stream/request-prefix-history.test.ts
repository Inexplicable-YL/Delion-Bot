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

it('distinguishes a sliding cache breakpoint from a content rewrite and a policy change', () => {
  const history = new RequestPrefixHistory();
  const capture = (messages: unknown[], accepted = true) => {
    const attempt = history.attempt(route);
    attempt.capture({ messages });
    return attempt.finish(accepted);
  };
  const marker = { type: 'ephemeral', ttl: '5m' };
  const block = { type: 'text', text: 'private request' };
  const next = { type: 'text', text: 'private answer' };
  const first = { role: 'user', content: [block] };
  const marked = { role: 'user', content: [{ ...block, cache_control: marker }] };
  const followup = {
    role: 'assistant',
    content: [{ ...next, cache_control: { ttl: '5m', type: 'ephemeral' } }],
  };
  const original = structuredClone(marked);
  capture([marked]);
  const append = capture([first, followup]);
  expect(marked).toEqual(original);
  expect(append).toMatchObject({ relation: 'append', sharedMessages: 1, cache: 'relocated' });
  expect(
    capture(
      [
        first,
        { role: 'assistant', content: [{ ...next, cache_control: { ...marker, ttl: '1h' } }] },
      ],
      false,
    ),
  ).toMatchObject({ relation: 'identical', cache: 'policy_change' });
  const changed = capture(
    [first, { role: 'assistant', content: [{ ...next, text: 'changed' }] }],
    false,
  );
  expect(changed).toMatchObject({
    relation: 'diverged',
    area: 'messages',
    firstChangedMessage: 1,
    change: 'replaced',
    cache: 'policy_change',
  });
  expect(capture([first])).toMatchObject({
    relation: 'diverged',
    change: 'removed',
    firstChangedMessage: 1,
  });
  expect(JSON.stringify([append, changed])).not.toMatch(/private|ephemeral|changed|5m/);
});

it('keeps user-defined fields inside tool inputs and schemas in the compared content', () => {
  const history = new RequestPrefixHistory();
  const capture = (input: string, schema: string, marked: boolean) => {
    const attempt = history.attempt(route);
    const control = marked ? { cache_control: { type: 'ephemeral' } } : {};
    attempt.capture({
      tools: [
        {
          name: 'lookup',
          input_schema: { properties: { cache_control: { type: schema } } },
          ...control,
        },
      ],
      system: [{ type: 'text', text: 'policy', ...control }],
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', input: { cache_control: input } }] },
      ],
    });
    return attempt.finish(true);
  };
  capture('value', 'string', true);
  expect(capture('value', 'string', false)).toMatchObject({
    relation: 'identical',
    cache: 'policy_change',
  });
  expect(capture('other', 'string', false)).toMatchObject({
    relation: 'diverged',
    area: 'messages',
  });
  expect(capture('other', 'number', false)).toMatchObject({ relation: 'diverged', area: 'tools' });
});
