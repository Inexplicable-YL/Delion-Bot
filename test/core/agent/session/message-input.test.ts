import { expect, it } from 'vitest';
import {
  encodeMeta,
  modelInputMessages,
  modelMessageText,
  splitMeta,
} from '../../../../src/core/agent/session/message-input';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  CHAT_TOKEN_CHARACTER,
  joinChatInputs,
  type ChatTokenPosition,
} from '../../../../src/core/protocol/chat-input';
import { chatAskInputSchema } from '../../../../src/core/protocol/agent';

const tokens: ChatTokenPosition[] = [
  { at: 0, token: { kind: 'skill', name: 'docx', origin: 'builtin' } },
  {
    at: 2,
    token: {
      kind: 'connector',
      provider: 'composio',
      name: 'Google Docs',
      slug: 'googledocs',
      logo: 'https://example.com/docs.svg',
    },
  },
];

it('stores native tokens and expands them only in model input', () => {
  const body = `${CHAT_TOKEN_CHARACTER} ${CHAT_TOKEN_CHARACTER} 修改文档`;
  const stored = encodeMeta({ turnId: 'turn', body, tokens }) + 'reference context\n' + body;
  expect(splitMeta(stored).meta).toMatchObject({ body, tokens });
  expect(stored).not.toContain('Use the docx skill.');
  const model = modelMessageText(stored);
  expect(model).toContain('reference context\nUse the docx skill.');
  expect(model).toContain('Composio toolset googledocs');
  expect(model).toContain('修改文档');
  expect(model).not.toContain(CHAT_TOKEN_CHARACTER);
  expect(model).not.toContain(tokens[1]!.token.kind === 'connector' ? tokens[1]!.token.logo : '');
  expect(splitMeta(stored).meta.tokens).toEqual(tokens);
  const messages: AgentMessage[] = [
    { role: 'user', content: [{ type: 'text', text: stored }], timestamp: 1 },
  ];
  const request = modelInputMessages(messages);
  expect(request[0]).toMatchObject({ content: [{ type: 'text', text: model }] });
  expect(modelInputMessages(request)).toEqual(request);
  expect(messages[0]).toMatchObject({ content: [{ type: 'text', text: stored }] });
});

it('leaves the session metadata out of model input', () => {
  const body = '看看这个项目';
  const stored = encodeMeta({ turnId: 'turn', body }) + 'reference context\n' + body;
  expect(modelMessageText(stored)).toBe('reference context\n' + body);
  const request = modelInputMessages([
    { role: 'user', content: [{ type: 'text', text: stored }], timestamp: 1 },
  ]);
  expect(request[0]).toMatchObject({
    content: [{ type: 'text', text: 'reference context\n' + body }],
  });
});

it('preserves image hints appended after a tokenized prompt body', () => {
  const body = `${CHAT_TOKEN_CHARACTER} ${CHAT_TOKEN_CHARACTER} 修改文档`;
  const prefix = 'reference context\n';
  const stored =
    encodeMeta({ turnId: 'turn', body, tokens, bodyOffset: prefix.length }) +
    prefix +
    body +
    '\n\n[Image converted to 1024x768.]';
  const model = modelMessageText(stored);
  expect(model).toContain('reference context\nUse the docx skill.');
  expect(model).toContain('Composio toolset googledocs');
  expect(model).toContain('修改文档\n\n[Image converted to 1024x768.]');
  expect(model).not.toContain('reference context\nreference context');
});

it('restoring queued inputs preserves token identities and adjusts their positions', () => {
  const restored = joinChatInputs([
    { text: `先处理 ${CHAT_TOKEN_CHARACTER}`, tokens: [{ ...tokens[0]!, at: 4 }] },
    { text: `${CHAT_TOKEN_CHARACTER} 再处理`, tokens: [{ ...tokens[1]!, at: 0 }] },
  ]);
  expect(restored.tokens).toEqual([
    { ...tokens[0]!, at: 4 },
    { ...tokens[1]!, at: 7 },
  ]);
  expect(
    chatAskInputSchema.parse({ ...restored, attachments: [], context: [], comments: [] }).tokens,
  ).toEqual(restored.tokens);
  expect(
    chatAskInputSchema.safeParse({
      ...restored,
      text: 'ordinary text',
      attachments: [],
      context: [],
      comments: [],
    }).success,
  ).toBe(false);
});

it('tells the model which site a site token points to', () => {
  const body = `对 ${CHAT_TOKEN_CHARACTER} 进行这些更改：标题改大`;
  const site = {
    kind: 'site' as const,
    id: '6b1f0c1e-1d2a-4c55-9f0e-1a2b3c4d5e6f',
    name: '周六读书会',
  };
  const stored = encodeMeta({ turnId: 'turn', body, tokens: [{ at: 2, token: site }] }) + body;
  const model = modelMessageText(stored);
  expect(model).toContain(`对 网站「周六读书会」（siteId: ${site.id}） 进行这些更改：标题改大`);
  expect(model).not.toContain(CHAT_TOKEN_CHARACTER);
  expect(
    chatAskInputSchema.parse({
      text: body,
      tokens: [{ at: 2, token: site }],
      attachments: [],
      context: [],
      comments: [],
    }).tokens,
  ).toEqual([{ at: 2, token: site }]);
});
