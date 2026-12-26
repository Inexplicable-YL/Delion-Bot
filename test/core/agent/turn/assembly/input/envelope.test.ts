import { expect, it } from 'vitest';
import {
  encodeMeta,
  modelMessageText,
  splitMeta,
} from '../../../../../../src/core/agent/session/message-input';
import { CHAT_TOKEN_CHARACTER as token } from '../../../../../../src/core/protocol/chat-input';
const body = token + ' inspect';
const meta = {
  turnId: 't',
  body,
  tokens: [{ at: 0, token: { kind: 'skill' as const, name: 'docs', origin: 'builtin' as const } }],
};
it('never replaces the end of a different message when a stored offset is stale', () => {
  const rest = 'input header\n' + body + '\n\n<hook_context>\nextra\n</hook_context>';
  expect(modelMessageText(encodeMeta({ ...meta, bodyOffset: 2 }) + rest)).toBe(rest);
  expect(modelMessageText(encodeMeta(meta) + rest)).toBe(
    rest.replace(token, 'Use the docs skill.'),
  );
  expect(modelMessageText(encodeMeta(meta) + 'updated text')).toBe('updated text');
});
it('removes corrupt metadata without dropping the original prompt or exposing serialized records', () => {
  for (const raw of ['null', '{broken', '{"body":1}', '{"turnId":{}}']) {
    const value = '<nisyro-meta>' + raw + '</nisyro-meta>\nbody';
    expect(modelMessageText(value)).toBe('body');
    expect(splitMeta(value).meta).toEqual({});
  }
});
it('ignores invalid native positions and corrupt collections without losing valid routing fields', () => {
  const record = JSON.stringify({
    ...meta,
    tokens: [...meta.tokens, ...meta.tokens],
    inputIds: ['one', 'one', 'two'],
    images: [null],
    sources: 'bad',
  });
  const stored = '<nisyro-meta>' + record + '</nisyro-meta>\n' + body;
  expect(modelMessageText(stored)).toBe(body);
  expect(splitMeta(stored).meta).toEqual({ turnId: 't', body, inputIds: ['one', 'two'] });
});
