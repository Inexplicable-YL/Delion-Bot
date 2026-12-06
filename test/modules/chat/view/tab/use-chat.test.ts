// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';
import { chatImageToken } from '../../../../../src/core/protocol/chat-input';
import {
  canSendInput,
  shouldRestoreDraft,
  showSentMessage,
} from '../../../../../src/modules/chat/view/tab/use-chat';

function chatWith(userTexts: string[]): WorkspaceChat {
  return {
    sessionId: 's1',
    projectId: null,
    cwd: null,
    configured: true,
    providerId: null,
    providerName: null,
    model: 'm',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: userTexts.map((content) => ({ role: 'user' as const, content })),
  };
}

describe('canSendInput（可发送判定，对照旧 use-chat.send 的 canSend）', () => {
  it('允许只发送附件，快捷入口直发仍要求文本', () => {
    expect(canSendInput('', false, 1)).toBe(true);
    expect(canSendInput('', true, 1)).toBe(false);
  });
  it('允许只发送回复评论', () => {
    expect(canSendInput('', false, 0, 1)).toBe(true);
  });
  it('直发文本要求非空（快捷入口不携带图片）', () => {
    expect(canSendInput('  ', true)).toBe(false);
    expect(canSendInput('帮我查日程', true)).toBe(true);
  });

  it('常规发送允许纯图片（内联图片 token）', () => {
    expect(canSendInput('', false)).toBe(false);
    expect(canSendInput('   ', false)).toBe(false);
    expect(
      canSendInput(chatImageToken('0b2b1e28-1111-4222-8333-444455556666', 'a.png'), false),
    ).toBe(true);
    expect(canSendInput('正文', false)).toBe(true);
  });
});

describe('shouldRestoreDraft（发送失败草稿恢复判定）', () => {
  it('快照读不到（IPC 失败）时恢复', () => {
    expect(shouldRestoreDraft(null, '帮我整理')).toBe(true);
  });

  it('消息未上屏（未配置模型等持久化前失败）时恢复', () => {
    expect(shouldRestoreDraft(chatWith(['上一条']), '帮我整理')).toBe(true);
  });

  it('消息已上屏（中断文案已落库）时不恢复，只报错', () => {
    expect(shouldRestoreDraft(chatWith(['上一条', '帮我整理']), '帮我整理')).toBe(false);
  });

  it('带内联图片的输入按剥离 token 后的正文比对（与持久化 content 一致）', () => {
    const token = chatImageToken('0b2b1e28-1111-4222-8333-444455556666', 'a.png');
    const sent = `看图${token}`;
    expect(shouldRestoreDraft(chatWith(['看图']), sent)).toBe(false);
    expect(shouldRestoreDraft(chatWith(['其他']), sent)).toBe(true);
  });
});

describe('showSentMessage（发送后立即上屏）', () => {
  const message = { role: 'user' as const, content: '新问题', startedAt: 2000 };

  it('服务端快照尚未包含新消息时追加并标记运行中', () => {
    const chat = chatWith(['上一条']);
    const shown = showSentMessage(chat, { message });
    expect(shown?.running).toBe(true);
    expect(shown?.messages.at(-1)).toBe(message);
  });

  it('编辑或重试时立即替换最后一轮', () => {
    const base = chatWith(['第一条', '旧问题']);
    const chat = {
      ...base,
      messages: [...base.messages, { role: 'assistant' as const, content: '旧回答' }],
    };
    const shown = showSentMessage(chat, { message, keptMessages: 1 });
    expect(shown?.running).toBe(true);
    expect(shown?.messages.map((item) => item.content)).toEqual(['第一条', '新问题']);
  });

  it('服务端写入发送之后的用户消息后改用快照', () => {
    const chat = chatWith(['上一条']);
    const arrived = {
      ...chat,
      messages: [...chat.messages, { role: 'user' as const, content: '新问题', startedAt: 2005 }],
    };
    expect(showSentMessage(arrived, { message })).toBe(arrived);
  });
});
