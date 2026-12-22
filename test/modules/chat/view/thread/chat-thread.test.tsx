// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';
import { ChatThread } from '../../../../../src/modules/chat/view/thread/ChatThread';
import { useChatDisplay } from '../../../../../src/modules/chat/view/display-settings';
import { ReplyTrace } from '../../../../../src/modules/chat/view/thread/ToolTimeline';
import { commentRange } from '../../../../../src/modules/chat/view/reply/ReplyComment';
import {
  CHAT_TOKEN_CHARACTER,
  type ChatTokenPosition,
} from '../../../../../src/core/protocol/chat-input';
import { EditorView } from '@codemirror/view';

vi.mock('../../../../../src/modules/chat/view/thread/Markdown', () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('../../../../../src/ui/use-media-query', () => ({ useMediaQuery: () => true }));
vi.mock('../../../../../src/modules/chat/view/thread/TurnChangesCard', () => ({
  TurnChangesCard: ({ turnId, defaultOpen }: { turnId: string; defaultOpen?: boolean }) => (
    <div data-default-open={String(defaultOpen ?? false)} data-turn-card={turnId} />
  ),
}));

let host: HTMLDivElement;
let root: Root;

const chat: WorkspaceChat = {
  sessionId: 'test-session',
  projectId: null,
  cwd: null,
  running: true,
  configured: true,
  providerId: null,
  providerName: null,
  model: 'test-model',
  modelUnavailable: false,
  effortLevels: [],
  effort: null,
  messages: [
    { role: 'user', content: '检查滚动' },
    { role: 'assistant', content: '正在回答', startedAt: 1 },
  ],
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: true, addListener() {}, removeListener() {} }));
  HTMLElement.prototype.scrollTo = () => {};
});

it('编辑重发保留原生 token 和连接器图标', async () => {
  const tokens: ChatTokenPosition[] = [
    {
      at: 0,
      token: {
        kind: 'connector',
        provider: 'composio',
        slug: 'googledocs',
        name: 'Google Docs',
        logo: 'https://example.com/docs.svg',
      },
    },
  ];
  const onEditLast = vi.fn();
  await act(async () =>
    root.render(
      <ChatThread
        onEditLast={onEditLast}
        chat={{
          ...chat,
          running: false,
          messages: [{ role: 'user', content: `${CHAT_TOKEN_CHARACTER} 修改文档`, tokens }],
        }}
      />,
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑消息"]')!.click());
  expect(host.querySelector('[aria-label="Google Docs 连接器"] img')?.getAttribute('src')).toBe(
    'https://example.com/docs.svg',
  );
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ changes: { from: 0, insert: '先 ' } }));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="重新发送"]')!.click());
  expect(onEditLast).toHaveBeenCalledWith(`先 ${CHAT_TOKEN_CHARACTER} 修改文档`, undefined, [
    { ...tokens[0]!, at: 2 },
  ]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('打开消息引用时先解析真实路径', async () => {
  const path = '/data/chat-share/test-session/report.md';
  const open = vi.fn();
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          permissionMode: 'full',
          messages: [{ role: 'user', content: '查看报告', sources: [{ key: path, title: path }] }],
        }}
        onOpenSource={open}
      />,
    ),
  );
  await act(async () =>
    host.querySelector<HTMLElement>(`[role="button"][title="${path}"]`)!.click(),
  );
  expect(open).toHaveBeenCalledWith(path);
});

it('对话过程显示实际命令并隐藏内部命令工具名', async () => {
  const command = 'git status --short';
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ReplyTrace
          durationMs={0}
          live
          startedAt={1}
          parts={[
            { type: 'reasoning', text: '先用 `command` 检查工作区。' },
            { type: 'text', text: '通过 command 检查工作区。' },
            {
              type: 'tools',
              results: [{ id: 'command', name: 'command', input: { command } }],
            },
          ]}
        />
      </QueryClientProvider>,
    ),
  );
  const toggle = [...host.querySelectorAll('[aria-label="对话过程"]')]
    .at(-1)!
    .querySelector('button')!;
  expect(toggle.textContent).toContain(command);
  await act(async () => toggle.click());
  expect(host.textContent).toContain('检查工作区');
  expect(host.textContent).not.toContain('command');
});

it('程序中的调用折叠在同一步，展开后可查看各自的目标与错误', async () => {
  const calls = [
    { id: 'p/1', name: 'read', arguments: { path: 'report.txt' }, status: 'ok' },
    {
      id: 'p/2',
      name: 'command',
      arguments: { command: 'git status' },
      status: 'error',
      error: 'denied',
    },
  ];
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ReplyTrace
          durationMs={0}
          live={false}
          parts={[
            {
              type: 'tools',
              results: [
                {
                  id: 'p',
                  name: 'run_code',
                  input: { code: 'return 1' },
                  finishedAt: 5,
                  output: { text: '1', details: { calls, previews: { 'p/1': 'report preview' } } },
                },
              ],
            },
          ]}
        />
      </QueryClientProvider>,
    ),
  );
  const toggles = host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]');
  expect(toggles).toHaveLength(1);
  expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggles[0]!.click());
  const rows = host.querySelectorAll('li');
  expect(rows[0]?.textContent).toContain('report.txt');
  expect(rows[1]?.textContent).toContain('git status');
  expect(rows[1]?.textContent).toContain('denied');
  expect(rows[0]?.textContent).not.toContain('report preview');
  await act(async () => rows[0]!.querySelector('button')!.click());
  expect(rows[0]?.textContent).toContain('report preview');
});

it('按完整轮次展开更早的对话，回到底部后释放旧消息', async () => {
  const messages: WorkspaceChat['messages'] = Array.from({ length: 40 }, (_, index) => {
    const turnId = index === 24 ? '23' : String(index);
    const content = `answer-${index}.`;
    return [
      { role: 'user' as const, content: `question-${index}.`, turnId },
      {
        role: 'assistant' as const,
        content,
        turnId,
        parts: [{ type: 'text' as const, text: content }],
      },
    ];
  }).flat();
  await act(async () => root.render(<ChatThread chat={{ ...chat, messages }} />));
  const viewport = host.querySelector<HTMLDivElement>('[aria-label="对话消息"]')!;
  Object.defineProperty(viewport, 'scrollHeight', { value: 1000 });
  const latest = viewport.querySelector('[data-reply-live]');
  expect(viewport.textContent).toContain('question-23.');
  expect(viewport.textContent).not.toContain('question-22.');
  await act(async () => viewport.querySelector('button')!.click());
  expect(viewport.textContent).toContain('question-22.');
  expect(viewport.textContent).not.toContain('question-0.');
  await act(async () => viewport.querySelector('button')!.click());
  expect(viewport.textContent).toContain('question-0.');
  expect(viewport.querySelector('[data-reply-live]')).toBe(latest);
  viewport.scrollTop = viewport.scrollHeight;
  await act(async () => {
    viewport.dispatchEvent(new Event('scroll'));
  });
  expect(viewport.textContent).not.toContain('question-22.');
  expect(viewport.querySelector('[data-reply-live]')).toBe(latest);
});

it('运行中可展开较早的中间回复，同时保留最新进展', async () => {
  const parts = Array.from({ length: 12 }, (_, index) => ({
    type: 'text' as const,
    text: `step-${index}.`,
  }));
  await act(async () => root.render(<ReplyTrace parts={parts} live durationMs={0} />));
  expect(host.textContent).toContain('step-11.');
  expect(host.textContent).not.toContain('step-0.');
  await act(async () => host.querySelector('button')!.click());
  expect(host.textContent).toContain('step-0.');
  expect(host.textContent).toContain('step-11.');
});

it('运行中逐段显示中间回复，完成后将过程合并折叠', async () => {
  const startedAt = Date.now() - 7_000;
  const parts: NonNullable<WorkspaceChat['messages'][number]['parts']> = [
    {
      type: 'reasoning',
      text: '先定位问题',
      startedAt,
      finishedAt: startedAt + 2_000,
    },
    { type: 'text', text: '正在检查相关文件。' },
    {
      type: 'reasoning',
      text: '确认现有实现',
      startedAt: startedAt + 3_000,
      finishedAt: startedAt + 5_000,
    },
    { type: 'text', text: '已找到原因，正在验证。' },
    { type: 'reasoning', text: '核对结果', startedAt: startedAt + 6_000 },
    { type: 'text', text: '验证完毕。' },
  ];
  const renderTurn = (count: number, running = true) =>
    act(async () =>
      root.render(
        <ChatThread
          chat={{
            ...chat,
            running,
            messages: [
              chat.messages[0]!,
              {
                role: 'assistant',
                content: parts
                  .slice(0, count)
                  .flatMap((part) => (part.type === 'text' ? [part.text] : []))
                  .join('\n\n'),
                startedAt,
                finishedAt: running ? undefined : startedAt + 7_000,
                parts: parts.slice(0, count),
              },
            ],
          }}
        />,
      ),
    );
  const visibleReplies = () => [...host.querySelectorAll('[data-assistant-body]:not([hidden] *)')];
  const traces = () => [...host.querySelectorAll('[aria-label="对话过程"]')];
  const toggle = (index: number) => traces()[index]!.querySelector('button')!;

  await renderTurn(2);
  const firstReply = visibleReplies()[0]!;
  expect(firstReply.textContent).toBe('正在检查相关文件。');
  expect(toggle(0).textContent).toBe('思考了 2 秒');
  expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
  expect(toggle(1).disabled).toBe(true);

  await renderTurn(3);
  expect(visibleReplies()[0]).toBe(firstReply);
  expect(toggle(1).disabled).toBe(false);

  await renderTurn(5);
  expect(visibleReplies().map((reply) => reply.textContent)).toEqual([
    '正在检查相关文件。',
    '已找到原因，正在验证。',
  ]);
  expect(toggle(1).textContent).toBe('思考了 3 秒');
  expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
  expect(toggle(2).disabled).toBe(false);

  await act(async () => toggle(0).click());
  expect(toggle(0).getAttribute('aria-expanded')).toBe('true');
  expect(toggle(1).getAttribute('aria-expanded')).toBe('false');

  await renderTurn(6, false);
  expect(traces()).toHaveLength(1);
  expect(toggle(0).textContent).toBe('思考了 7 秒');
  expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
  expect(visibleReplies().map((reply) => reply.textContent)).toEqual(['验证完毕。']);
  await act(async () => toggle(0).click());
  expect(visibleReplies()).toHaveLength(3);
});

it('本地命令和回执按时间显示为普通消息', async () => {
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          running: false,
          messages: [
            {
              role: 'assistant',
              content: '上一条',
              startedAt: 1,
              parts: [{ type: 'text', text: '上一条' }],
            },
            { role: 'user', content: '继续聊天', startedAt: 4 },
          ],
        }}
        commandReplies={[
          { input: '/autocompact 300k', reply: '已设置为 300k tokens。', sentAt: 2, repliedAt: 3 },
        ]}
        onSaveNote={vi.fn()}
      />,
    ),
  );
  expect(host.querySelector('[aria-label="对话消息"]')?.textContent).toBe(
    '上一条/autocompact 300k已设置为 300k tokens。继续聊天',
  );
  expect(host.querySelectorAll('button[aria-label="复制回答"]')).toHaveLength(1);
  expect(host.querySelectorAll('button[aria-label="保存为笔记"]')).toHaveLength(1);
  const localReply = [...host.querySelectorAll('p')].find(
    (p) => p.textContent === '已设置为 300k tokens。',
  )!;
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(localReply);
  selection.addRange(range);
  expect(commentRange(selection, host)).toBeNull();
  selection.removeAllRanges();
});

it('压缩分隔线位于旧回复之后，点击才显示摘要', async () => {
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          running: false,
          messages: [{ role: 'assistant', content: '', compacted: true }, ...chat.messages],
        }}
        compactionHistory={[
          ...chat.messages,
          {
            role: 'assistant',
            content: '压缩后的摘要',
            compacted: true,
            entryId: 'compaction-1',
            compaction: { mode: 'manual', releasedTokens: 100_000 },
          },
        ]}
        messagesAfterCompaction={[]}
      />,
    ),
  );
  const summary = host.querySelector('summary')!;
  expect(summary.textContent).toBe('上下文已压缩 · 手动 · 100k tokens 已释放');
  expect(host.textContent?.indexOf('正在回答')).toBeLessThan(
    host.textContent!.indexOf(summary.textContent!),
  );
  expect(host.textContent).not.toContain('压缩后的摘要');
  await act(async () => summary.click());
  await vi.waitFor(() => expect(host.textContent).toContain('压缩后的摘要'));
});

it('压缩前后的推理合并折叠，不在分隔线上方展开', async () => {
  const reason = (text: string, at: number) => ({
    type: 'reasoning' as const,
    text,
    startedAt: at,
    finishedAt: at + 1_000,
  });
  const base: WorkspaceChat['messages'] = [
    { role: 'user', content: '检查' },
    {
      role: 'assistant',
      content: '',
      turnId: 'turn-1',
      startedAt: 1,
      finishedAt: 1_001,
      parts: [reason('压缩前推理', 1)],
    },
    { role: 'assistant', content: '', compacted: true },
  ];
  const live: WorkspaceChat['messages'][number] = {
    role: 'assistant',
    content: '',
    turnId: 'turn-1',
    startedAt: 5_000,
    parts: [reason('压缩后推理', 5_000)],
  };
  const traces = () => [...host.querySelectorAll('[aria-label="对话过程"]')];

  await act(async () =>
    root.render(<ChatThread chat={{ ...chat, running: true, messages: [...base, live] }} />),
  );
  expect(traces()).toHaveLength(1);
  expect(host.textContent).not.toContain('压缩前推理');

  const done: WorkspaceChat['messages'][number] = {
    ...live,
    content: '完成',
    finishedAt: 6_000,
    parts: [...live.parts!, { type: 'text', text: '完成' }],
  };
  await act(async () =>
    root.render(<ChatThread chat={{ ...chat, running: false, messages: [...base, done] }} />),
  );
  expect(traces()).toHaveLength(1);
  expect(traces()[0]!.querySelector('button')?.textContent).toContain('思考了');
  await act(async () => traces()[0]!.querySelector('button')?.click());
  await act(async () =>
    [...traces()[0]!.querySelectorAll('button')].slice(1).forEach((button) => button.click()),
  );
  expect(traces()[0]!.textContent).toContain('压缩前推理');
  expect(traces()[0]!.textContent).toContain('压缩后推理');
});

it('整轮失败显示错误卡与重试，重试以原文重发', async () => {
  const onEditLast = vi.fn();
  await act(async () =>
    root.render(
      <ChatThread
        onEditLast={onEditLast}
        chat={{
          ...chat,
          running: false,
          messages: [
            chat.messages[0]!,
            {
              role: 'assistant',
              content: '本次执行中断：模型请求失败（HTTP 401）',
              interrupted: true,
              startedAt: 1,
              finishedAt: 2,
              parts: [{ type: 'text', text: '本次执行中断：模型请求失败（HTTP 401）' }],
            },
          ],
        }}
      />,
    ),
  );
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain('HTTP 401');
  await act(async () => alert.querySelector('button')!.click());
  expect(onEditLast).toHaveBeenCalledWith('检查滚动', undefined);
});

it('插入消息立即显示在当前输出后，送达后只在实际位置显示一次', async () => {
  const turnId = 'turn-1';
  const messages: WorkspaceChat['messages'] = [
    { role: 'user', content: '先做 A', turnId },
    { role: 'assistant', content: '正在做 A', turnId, parts: [{ type: 'text', text: '正在做 A' }] },
  ];
  await act(async () =>
    root.render(<ChatThread chat={{ ...chat, messages, running: true, queued: ['顺便做 B'] }} />),
  );
  expect(host.textContent).toMatch(/正在做 A[\s\S]*顺便做 B/);
  expect(host.querySelectorAll('button[aria-label="复制消息"]')).toHaveLength(2);
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          running: true,
          queued: [],
          messages: [
            ...messages,
            { role: 'user', content: '顺便做 B', turnId },
            {
              role: 'assistant',
              content: '已经开始 B',
              turnId,
              parts: [{ type: 'text', text: '已经开始 B' }],
            },
          ],
        }}
      />,
    ),
  );
  expect(host.textContent).toMatch(/正在做 A[\s\S]*顺便做 B[\s\S]*已经开始 B/);
  expect(host.textContent?.match(/顺便做 B/g)).toHaveLength(1);
});

it.each(['project-1', null])('插队后只显示一张改动卡片 (%s)', async (projectId) => {
  const turnId = 'turn-1';
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          projectId,
          running: false,
          messages: [
            { role: 'user', content: '先做 A', turnId },
            {
              role: 'assistant',
              content: '在做 A',
              startedAt: 1,
              finishedAt: 2,
              turnId,
              parts: [{ type: 'text', text: '在做 A' }],
            },
            { role: 'user', content: '顺便做 B', turnId },
            {
              role: 'assistant',
              content: 'A 和 B 都做完了',
              startedAt: 3,
              finishedAt: 4,
              turnId,
              parts: [{ type: 'text', text: 'A 和 B 都做完了' }],
            },
          ],
        }}
      />,
    ),
  );
  const cards = [...host.querySelectorAll('[data-turn-card]')];
  expect(cards).toHaveLength(1);
  expect(cards[0]!.parentElement!.textContent).toContain('A 和 B 都做完了');
});

it('只有最后一个回复的改动卡片默认展开，简约时全部收起', async () => {
  await act(async () =>
    root.render(
      <ChatThread
        chat={{
          ...chat,
          running: false,
          messages: [
            { role: 'user', content: '先做 A', turnId: 'turn-1' },
            {
              role: 'assistant',
              content: '做完了 A',
              startedAt: 1,
              finishedAt: 2,
              turnId: 'turn-1',
              parts: [{ type: 'text', text: '做完了 A' }],
            },
            { role: 'user', content: '再做 B', turnId: 'turn-2' },
            {
              role: 'assistant',
              content: '做完了 B',
              startedAt: 3,
              finishedAt: 4,
              turnId: 'turn-2',
              parts: [{ type: 'text', text: '做完了 B' }],
            },
          ],
        }}
      />,
    ),
  );
  const openStates = () =>
    [...host.querySelectorAll('[data-turn-card]')].map((card) =>
      card.getAttribute('data-default-open'),
    );
  expect(openStates()).toEqual(['false', 'true']);
  await act(async () => useChatDisplay.setState({ changesCard: 'compact' }));
  expect(openStates()).toEqual(['false', 'false']);
  await act(async () => useChatDisplay.setState({ changesCard: 'detailed' }));
});

it('连续询问后只在最终回答下方显示改动、来源和回答操作', async () => {
  const turnId = 'turn-1';
  const onSaveNote = vi.fn();
  const onFork = vi.fn();
  const messages: WorkspaceChat['messages'] = [
    ...['first', 'second'].flatMap((id) => {
      const results = [
        {
          id: `page-${id}`,
          name: 'web_fetch',
          input: { url: 'https://example.com/article' },
          output: {
            text: JSON.stringify({
              title: 'Article',
              source: { url: 'https://example.com/article' },
            }),
          },
        },
        { id, name: 'ask_user', input: {}, output: { text: '等待回答' } },
      ];
      return [
        { role: 'user' as const, content: '继续', turnId },
        {
          role: 'assistant' as const,
          content: '确认后继续处理',
          turnId,
          entryId: id,
          toolResults: results,
          parts: [
            { type: 'reasoning' as const, text: '需要确认' },
            { type: 'text' as const, text: '确认后继续处理' },
            { type: 'tools' as const, results },
          ],
        },
      ];
    }),
    { role: 'user', content: '继续', turnId },
    {
      role: 'assistant',
      content: '完成',
      turnId,
      entryId: 'final',
      parts: [{ type: 'text', text: '完成' }],
    },
  ];
  const client = new QueryClient();
  const render = (count: number, running = false) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ChatThread
            chat={{ ...chat, running, messages: messages.slice(0, count) }}
            onSaveNote={onSaveNote}
            onFork={onFork}
          />
        </QueryClientProvider>,
      ),
    );
  await render(2);
  expect(host.querySelectorAll('[data-turn-card]')).toHaveLength(0);
  expect(host.querySelector('button[aria-label="复制回答"]')).toBeNull();
  expect(host.querySelector('button[aria-label="保存为笔记"]')).toBeNull();
  expect(host.querySelector('button[aria-label="更多操作"]')).toBeNull();
  expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
  await render(4);
  expect(host.querySelectorAll('[data-turn-card]')).toHaveLength(0);
  expect(host.querySelector('button[aria-label="复制回答"]')).toBeNull();
  expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
  await render(5, true);
  expect(host.querySelectorAll('[data-turn-card]')).toHaveLength(0);
  expect(host.querySelector('button[aria-label="复制回答"]')).toBeNull();
  await render(6, true);
  expect(host.querySelectorAll('[data-turn-card]')).toHaveLength(0);
  expect(host.querySelector('button[aria-label="复制回答"]')).toBeNull();
  await render(6);
  const cards = host.querySelectorAll('[data-turn-card]');
  expect(cards).toHaveLength(1);
  const trace = host.querySelector('[aria-label="对话过程"]')!;
  expect(cards[0]!.previousElementSibling?.contains(trace)).toBe(true);
  expect(trace.compareDocumentPosition(cards[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelectorAll('button[aria-label="复制回答"]')).toHaveLength(1);
  expect(host.querySelectorAll('button[aria-label="保存为笔记"]')).toHaveLength(1);
  expect(host.querySelectorAll('button[aria-label="更多操作"]')).toHaveLength(1);
  const source = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(source).not.toBeNull();
  await act(async () => source.click());
  expect(document.querySelector('[aria-label="来源"] a')?.getAttribute('href')).toBe(
    'https://example.com/article',
  );
});

it.each([
  ['执行或审批等待', true, {}],
  ['停止', false, { stopped: true }],
  ['失败', false, { interrupted: true }],
] as const)('%s时保留中间正文，不显示最终回答的卡片和操作', async (_scenario, running, flags) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatThread
          chat={{
            ...chat,
            running,
            messages: [
              { role: 'user', content: '开始', turnId: 'turn-1' },
              {
                role: 'assistant',
                content: '中间进度',
                turnId: 'turn-1',
                entryId: 'intermediate',
                parts: [
                  { type: 'reasoning', text: '继续检查' },
                  { type: 'text', text: '中间进度' },
                ],
                toolResults: [
                  {
                    id: 'page',
                    name: 'web_fetch',
                    input: { url: 'https://example.com/article' },
                    output: {
                      text: JSON.stringify({ source: { url: 'https://example.com/article' } }),
                    },
                  },
                ],
                ...flags,
              },
            ],
          }}
          onSaveNote={vi.fn()}
          onFork={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  const body = host.querySelector('[data-assistant-body]');
  expect(body).not.toBeNull();
  expect(body!.closest('[hidden]')).toBeNull();
  expect(host.querySelectorAll('[data-turn-card]')).toHaveLength(0);
  expect(host.querySelector('button[aria-label="复制回答"]')).toBeNull();
  expect(host.querySelector('button[aria-label="保存为笔记"]')).toBeNull();
  expect(host.querySelector('button[aria-label="更多操作"]')).toBeNull();
  expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
});

it.each([
  ['同一轮补充要求', 'turn-1', {}],
  ['手动打断后续问', 'turn-2', { stopped: true }],
  ['进程重启后继续', 'turn-2', {}],
] as const)('%s时等最终回复完成再一起折叠推理', async (_scenario, nextTurnId, flags) => {
  const messages: WorkspaceChat['messages'] = [
    { role: 'user', content: '先检查' },
    {
      role: 'assistant',
      content: '',
      turnId: 'turn-1',
      startedAt: 1,
      finishedAt: 2_001,
      parts: [{ type: 'reasoning', text: '第一段推理' }],
      ...flags,
    },
    { role: 'user', content: '继续检查' },
    {
      role: 'assistant',
      content: '检查完毕',
      turnId: nextTurnId,
      startedAt: 60_001,
      finishedAt: 64_001,
      parts: [
        { type: 'reasoning', text: '第二段推理' },
        { type: 'text', text: '检查完毕' },
      ],
    },
  ];
  const traces = () => Array.from(host.querySelectorAll('[aria-label="对话过程"]'));
  await act(async () => root.render(<ChatThread chat={{ ...chat, messages }} />));
  expect(traces()[0]?.querySelector('[data-assistant-body]')).toBeNull();
  expect(traces()[1]?.querySelector('[data-assistant-body]')?.textContent).toBe('检查完毕');
  await act(async () => traces()[0]?.querySelector('button')?.click());
  expect(traces()[0]?.textContent).toContain('第一段推理');

  await act(async () => root.render(<ChatThread chat={{ ...chat, messages, running: false }} />));
  expect(traces()).toHaveLength(1);
  const trace = traces()[0]!;
  expect(trace.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
  expect(trace.querySelector('button')?.textContent).toContain('6 秒');
  expect(trace.querySelector('[data-assistant-body]')?.textContent).toBe('检查完毕');
  await act(async () => trace.querySelector('button')?.click());
  expect(trace.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
  await act(async () =>
    Array.from(trace.querySelectorAll('button'))
      .slice(1)
      .forEach((button) => button.click()),
  );
  expect(trace.textContent).toContain('第一段推理');
  expect(trace.textContent).toContain('第二段推理');
});

it('在回复操作栏左侧显示来源，点击可打开来源链接列表', async () => {
  const url = 'https://example.com/article';
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatThread
          chat={{
            ...chat,
            running: false,
            messages: [
              {
                role: 'assistant',
                content: '回答',
                toolResults: [
                  {
                    id: 'page',
                    name: 'web_fetch',
                    input: { url },
                    output: { text: JSON.stringify({ title: 'Article', source: { url } }) },
                  },
                ],
              },
            ],
          }}
        />
      </QueryClientProvider>,
    ),
  );
  const trigger = host.querySelector('button')!;
  expect(trigger.textContent).toBe('Article');
  await act(async () => trigger.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('a')?.href).toBe(url);
});

it.each([true, false])('只为已结束轮次之后收到的后台任务显示独立回执 (%s)', async (newTurn) => {
  const turnId = 'first-turn';
  const noticeTurnId = newTurn ? 'notice-turn' : turnId;
  const messages: WorkspaceChat['messages'] = [
    { role: 'user', content: '启动构建', turnId },
    {
      role: 'assistant',
      content: '构建已在后台启动',
      parts: [{ type: 'text', text: '构建已在后台启动' }],
      turnId,
    },
  ];
  const notice: WorkspaceChat['messages'][number] = {
    role: 'assistant',
    content: '构建输出末尾',
    task: {
      taskId: 'build-task',
      noticeId: 'notice',
      kind: 'bash',
      label: 'pnpm build',
      status: 'completed',
      durationMs: 1000,
      ...(newTurn && { turnId: noticeTurnId }),
    },
  };
  const render = (running: boolean, transcript: WorkspaceChat['messages']) =>
    act(async () => root.render(<ChatThread chat={{ ...chat, messages: transcript, running }} />));
  const copyButtons = () => host.querySelectorAll('button[aria-label="复制回答"]');

  await render(!newTurn, messages);
  expect(copyButtons()).toHaveLength(newTurn ? 1 : 0);

  const transcript: WorkspaceChat['messages'] = [
    ...messages,
    notice,
    { role: 'assistant', content: '', parts: [], turnId: noticeTurnId },
  ];
  await render(true, transcript);
  const receipt = () => host.querySelector('[role="group"][aria-label="后台任务回执"]');
  expect(Boolean(receipt())).toBe(newTurn);
  if (newTurn) {
    await act(async () => receipt()!.querySelector('button')!.click());
    expect(receipt()?.textContent).toContain('构建输出末尾');
  }

  await render(false, [
    ...transcript.slice(0, -1),
    {
      role: 'assistant',
      content: '构建完成',
      parts: [{ type: 'text', text: '构建完成' }],
      turnId: noticeTurnId,
    },
  ]);
  expect(Boolean(receipt())).toBe(newTurn);
  expect(copyButtons()).toHaveLength(newTurn ? 2 : 1);
});

it.each(['completed', 'failed', 'stopped'] as const)(
  '后台任务 %s 与前后推理共同折叠，展开后保留通知输出',
  async (status) => {
    const turnId = 'background-turn';
    const messages: WorkspaceChat['messages'] = [
      { role: 'user', content: '检查构建', turnId },
      {
        role: 'assistant',
        content: '',
        turnId,
        parts: [{ type: 'reasoning', text: '启动构建并继续检查' }],
      },
      {
        role: 'assistant',
        content: '构建输出末尾',
        task: {
          taskId: 'build-task',
          noticeId: 'notice',
          kind: 'bash',
          label: 'pnpm build',
          status,
          durationMs: 1000,
          turnId,
        },
      },
      {
        role: 'assistant',
        content: '检查完成',
        turnId,
        parts: [
          { type: 'reasoning', text: '检查任务结果' },
          { type: 'text', text: '检查完成' },
        ],
      },
    ];
    const render = (running: boolean) =>
      act(async () => root.render(<ChatThread chat={{ ...chat, messages, running }} />));
    await render(true);
    const taskTrace = host.querySelectorAll('[aria-label="对话过程"]')[1]!;
    const taskToggle = taskTrace.querySelector('button')!;
    expect(taskToggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => taskToggle.click());
    expect(taskToggle.getAttribute('aria-expanded')).toBe('true');
    expect(taskTrace.textContent).toContain('构建输出末尾');
    await render(false);
    const traces = host.querySelectorAll('[aria-label="对话过程"]');
    expect(traces).toHaveLength(1);
    const trace = traces[0]!;
    expect(trace.querySelector('[data-assistant-body]')?.textContent).toBe('检查完成');
    expect(trace.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => trace.querySelector('button')!.click());
    await act(async () =>
      Array.from(
        trace.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]'),
      ).forEach((button) => button.click()),
    );
    expect(trace.textContent).toContain('启动构建并继续检查');
    expect(trace.textContent).toContain('构建输出末尾');
    expect(trace.textContent).toContain('检查任务结果');
  },
);
