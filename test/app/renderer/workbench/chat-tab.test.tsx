// @vitest-environment jsdom
import { act } from 'react';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../src/core/protocol/agent';
import type { LocalCommandReply } from '../../../../src/modules/chat/contract';
import { useSidechats } from '../../../../src/modules/chat/view/session/sidechat-store';

const { api, delion, runListeners } = vi.hoisted(() => {
  const runListeners = new Set<
    (event: { sessionId: string; runId: string; status: string }) => void
  >();
  const api: Record<string, (input: never) => unknown> = {};
  const delion = {
    bridge: {
      invoke: async (channel: string, input: never) => api[channel]!(input),
      subscribe: (
        channel: string,
        listener: (event: { sessionId: string; runId: string; status: string }) => void,
      ) => {
        if (channel === 'agent:run-event') runListeners.add(listener);
        return () => runListeners.delete(listener);
      },
    },
  };
  vi.stubGlobal('delionBot', delion);
  return { api, delion, runListeners };
});
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';
import { DocumentChat } from '../../../../src/app/renderer/workbench/DocumentChat';
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';
import { useWorkspaceStore } from '../../../../src/modules/workspace/view';
import {
  ChatTab,
  ChatTabSourceProvider,
  useChatDrafts,
  useSessions,
} from '../../../../src/modules/chat/view';

vi.mock('../../../../src/modules/chat/view/composer/ChatComposer', () => ({
  ChatComposer: ({
    value,
    onChange,
    onSend,
    onSelectProject,
    projectSwitching,
    notice,
    embedded,
  }: {
    value: string;
    onChange: (value: string) => void;
    onSend: (mode: 'queue' | 'insert') => void;
    onSelectProject?: (projectId: string | null) => void;
    projectSwitching?: boolean;
    notice?: string | null;
    embedded?: boolean;
  }) => (
    <>
      {embedded ? (
        <div role="textbox" aria-label="消息输入" contentEditable="true" />
      ) : (
        <input
          aria-label="消息输入"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <button aria-label="排队" onClick={() => onSend('queue')} />
      <button disabled={projectSwitching} onClick={() => onSend('insert')}>
        发送
      </button>
      {onSelectProject && <button onClick={() => onSelectProject('project')}>选择项目</button>}
      {notice && <p role="alert">{notice}</p>}
    </>
  ),
}));
vi.mock('../../../../src/modules/chat/view/thread/ChatThread', () => ({
  ChatThread: ({
    chat,
    commandReplies = [],
  }: {
    chat: WorkspaceChat;
    commandReplies?: LocalCommandReply[];
  }) => (
    <div aria-label="对话消息">
      {[
        ...chat.messages.map((message) => message.content),
        ...commandReplies.flatMap(({ input, reply }) => [input, reply]),
      ].join('\n')}
    </div>
  ),
}));

notifyManager.setScheduler(queueMicrotask);

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

const closed: string[] = [];

function Session({ floating = false }: { floating?: boolean }) {
  const source = {
    navigate: useNavigationStore.getState().navigate,
    workbench: {
      open: () => {},
      openDocument: () => {},
      close: (tab: string) => void closed.push(tab),
    },
    opensLink: () => false,
  };
  return (
    <QueryClientProvider client={queryClient}>
      <ChatTabSourceProvider source={source}>
        <ChatTab tabId="chat:first" groupId="primary" floating={floating} />
      </ChatTabSourceProvider>
    </QueryClientProvider>
  );
}

function emptyChat(sessionId: string): WorkspaceChat {
  return {
    sessionId,
    projectId: null,
    cwd: null,
    configured: true,
    providerId: null,
    providerName: null,
    model: 'test',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: [],
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useNavigationStore.setState({
    view: 'chat',
    projectId: null,
    sessionId: 'first',
    backStack: [],
    forwardStack: [],
  });
  useWorkbenchLayout.setState({ pendingReveal: null });
  useSessions.setState({ chats: { first: emptyChat('first') }, lists: {} });
  closed.length = 0;
  useWorkspaceStore.setState({ workspace: { directory: '', entries: [] } });
  useChatDrafts.setState({ drafts: {} });
  useSidechats.setState({ views: {}, collapsed: {}, entered: {} });
  for (const channel of Object.keys(api)) delete api[channel];
  Object.assign(api, {
    'agent:create-session': async () => emptyChat('first'),
    'chat:listSessions': async () => [],
    'chat:projectContext': async () => ({ instruction: '', files: [] }),
    'chat:localCommandReplies': async () => [],
    'agent:open-session': async ({ sessionId }: { sessionId: string }) =>
      useSessions.getState().chats[sessionId]!,
    'agent:ask': async ({ sessionId, text }: { sessionId: string; text: string }) => ({
      ...emptyChat(sessionId),
      messages: [
        { role: 'user' as const, content: text },
        { role: 'assistant' as const, content: '回答' },
      ],
    }),
  });
  vi.stubGlobal('delionBot', delion);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

it('/btw 打开旁问后直接发送问题正文', async () => {
  const side = { parentId: 'first', running: false, messages: [] };
  api['agent:open-sidechat'] = vi.fn(async () => side);
  api['agent:ask-sidechat'] = vi.fn(async () => side);
  const ask = vi.spyOn(api, 'agent:ask');
  await act(async () => root.render(<Session />));
  await act(async () => useChatDrafts.getState().update('first', { prompt: '/btw 隔壁的问题' }));
  await act(async () => {
    [...host.querySelectorAll('button')].find((button) => button.textContent === '发送')!.click();
  });
  expect(api['agent:open-sidechat']).toHaveBeenCalledWith({ parentId: 'first' });
  expect(api['agent:ask-sidechat']).toHaveBeenCalledWith({
    parentId: 'first',
    text: '隔壁的问题',
    attachments: [],
    context: [],
    sessions: [],
    comments: [],
  });
  expect(ask).not.toHaveBeenCalled();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  delete window.delionBot;
  vi.unstubAllGlobals();
});

it('starts a file conversation directly and can switch to another project session', async () => {
  const projectId = crypto.randomUUID();
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const fresh = crypto.randomUUID();
  const path = '/repo/draft.md';
  const sessions = [
    { id: first, title: '自动会话' },
    { id: second, title: '手动会话' },
  ];
  api['chat:projectFileSessions'] = vi.fn(
    ({ opened, selected }: { opened: string[]; selected?: string }) => ({
      sessionId: selected ?? opened[0] ?? null,
      sessions,
    }),
  );
  const create = vi.fn(() => fresh);
  api['chat:createProjectFileSession'] = create;
  api['chat:sessionTitle'] = (id: string) =>
    sessions.find((session) => session.id === id)?.title ?? '新对话';
  useSessions.setState({
    chats: {
      [first]: { ...emptyChat(first), projectId },
      [second]: { ...emptyChat(second), projectId },
      [fresh]: { ...emptyChat(fresh), projectId },
    },
  });
  const { owner, root: previousRoot, documentChatSessions } = useWorkbenchLayout.getState();
  useWorkbenchLayout.setState({
    owner: { kind: 'project', id: projectId },
    root: {
      type: 'group',
      id: 'primary',
      active: `document:${path}`,
      tabs: [`document:${path}`],
    },
  });
  const quote = { quote: '文件选区', comment: '' };
  const renderFile = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <DocumentChat entryId={path} groupId="primary">
            {(onQuote) => <button onClick={() => onQuote(quote)}>提出修改请求</button>}
          </DocumentChat>
        </QueryClientProvider>,
      ),
    );
  const menu = () => host.querySelector<HTMLButtonElement>('button[aria-label^="选择会话"]')!;
  const radio = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent === title,
    )!;
  try {
    await renderFile();
    expect(create).toHaveBeenCalledExactlyOnceWith(projectId);
    expect(menu().getAttribute('aria-label')).toContain('新对话');
    await act(async () =>
      useWorkbenchLayout.setState({
        root: {
          type: 'group',
          id: 'primary',
          active: `document:${path}`,
          tabs: [`chat:${first}`, `document:${path}`],
        },
      }),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="展开会话记录"]')!.click(),
    );
    await act(async () =>
      menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(radio('自动会话').getAttribute('aria-checked')).toBe('true');
    await act(async () => radio('手动会话').click());
    expect(menu().getAttribute('aria-label')).toContain('手动会话');
    expect(host.querySelector('[aria-label="收起会话记录"]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    await act(async () => root.render(null));
    await renderFile();
    await act(async () =>
      [...host.querySelectorAll('button')]
        .find((button) => button.textContent === '提出修改请求')!
        .click(),
    );
    expect(useChatDrafts.getState().drafts[second]?.comments).toEqual([quote]);
    expect(useChatDrafts.getState().drafts[first]).toBeUndefined();

    await act(async () =>
      menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(radio('手动会话').getAttribute('aria-checked')).toBe('true');
  } finally {
    await act(async () => root.render(null));
    useWorkbenchLayout.setState({ owner, root: previousRoot, documentChatSessions });
  }
});

it('随聊发送首条消息后继续在同一会话里显示回复', async () => {
  await act(async () => root.render(<Session />));
  await act(async () => useChatDrafts.getState().update('first', { prompt: '测试随聊' }));
  await act(async () =>
    host.querySelectorAll('button').forEach((button) => {
      if (button.textContent === '发送') button.click();
    }),
  );
  expect(host.querySelector('[aria-label="对话消息"]')?.textContent).toBe('测试随聊\n回答');
  expect(useNavigationStore.getState()).toMatchObject({ view: 'chat', sessionId: 'first' });
});

it('新悬浮对话在输入时保持收起，发送首条消息时立即显示记录', async () => {
  const reply = Promise.withResolvers<WorkspaceChat>();
  api['agent:ask'] = vi.fn(() => reply.promise);
  await act(async () => root.render(<Session floating />));
  const input = host.querySelector<HTMLElement>('[role="textbox"]')!;
  const expanded = () => host.querySelector('header button')?.getAttribute('aria-expanded');
  await act(async () => {
    input.focus();
    useChatDrafts.getState().update('first', {
      prompt: '从悬浮对话发送',
      comments: [{ quote: '一条引用', comment: '' }],
    });
  });
  expect(expanded()).toBe('false');
  expect(host.querySelector('[aria-label="对话消息"]')).toBeNull();

  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === '发送')!.click(),
  );
  expect(expanded()).toBe('true');
  expect(host.querySelector('[aria-label="对话消息"]')?.textContent).toBe('从悬浮对话发送');

  await act(async () =>
    reply.resolve({
      ...emptyChat('first'),
      messages: [{ role: 'user', content: '从悬浮对话发送' }],
    }),
  );
  await act(async () => {
    input.blur();
    host.querySelector<HTMLButtonElement>('button[aria-label="收起会话记录"]')!.click();
  });
  expect(expanded()).toBe('false');
  await act(async () => input.focus());
  expect(expanded()).toBe('true');

  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="收起会话记录"]')!.click(),
  );
  await act(async () =>
    useChatDrafts.getState().update('first', { comments: [{ quote: '新的引用', comment: '' }] }),
  );
  expect(expanded()).toBe('true');
});

it('空会话切换归属后跟随到项目工作台，草稿保留并可发送', async () => {
  const cwd = 'D:/workspace/project';
  const moved = { ...emptyChat('first'), projectId: 'project', cwd };
  useWorkspaceStore.setState({
    workspace: {
      directory: 'D:/workspace',
      entries: [
        {
          id: 'project',
          kind: 'project',
          name: '测试项目',
          parentId: null,
          updatedAt: '',
          path: cwd,
        },
      ],
    },
  });
  let finishMove!: () => void;
  api['chat:move'] = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishMove = resolve;
      }),
  );
  api['agent:open-session'] = async () => moved;
  const ask = vi.fn(async ({ text }: { text: string }): Promise<WorkspaceChat> => ({
    ...moved,
    messages: [{ role: 'user', content: text }],
  }));
  api['agent:ask'] = ask;
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((node) => node.textContent === text)!;
  await act(async () => root.render(<Session />));
  await act(async () => useChatDrafts.getState().update('first', { prompt: '已有草稿' }));
  await act(async () => button('选择项目').click());
  expect(api['chat:move']).toHaveBeenCalledWith({ id: 'first', projectId: 'project' });
  expect(button('发送').disabled).toBe(true);
  await act(async () => finishMove());
  expect(host.querySelector('h1')?.textContent).toBe('测试项目');
  expect(host.querySelector<HTMLInputElement>('input[aria-label="消息输入"]')?.value).toBe(
    '已有草稿',
  );
  expect(useSessions.getState().chats.first?.cwd).toBe(cwd);
  await act(async () => button('发送').click());
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'first', text: '已有草稿' }),
  );
  expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'project' });
  expect(useWorkbenchLayout.getState().pendingReveal?.tabId).toBe('chat:first');
  expect(closed).toEqual([]);
});

it('项目新会话始终显示项目面板，近期只打开当前项目的历史会话', async () => {
  const projectId = 'project';
  const cwd = 'D:/workspace/project';
  useWorkspaceStore.setState({
    workspace: {
      directory: 'D:/workspace',
      entries: [
        {
          id: projectId,
          kind: 'project',
          name: '测试项目',
          parentId: null,
          updatedAt: '',
          path: cwd,
        },
      ],
    },
  });
  useSessions.getState().putChat('new', { ...emptyChat('new'), projectId, cwd });
  const source = {
    navigate: useNavigationStore.getState().navigate,
    workbench: { open: () => {}, openDocument: () => {}, close: () => {} },
    opensLink: () => false,
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ChatTabSourceProvider source={source}>
          <ChatTab tabId="chat:new" groupId="group" />
        </ChatTabSourceProvider>
      </QueryClientProvider>,
    ),
  );
  const panel = host.querySelector('[aria-label="项目设置面板"]')!;
  const tabs = () => [...panel.querySelectorAll('button')].map((button) => button.textContent);
  expect(tabs()).toEqual(['建议', '说明', '文件']);

  const summary = (id: string, title: string, updatedAt: string, pool: string | null) => ({
    id,
    title,
    updatedAt,
    projectId: pool,
    createdAt: updatedAt,
    pinned: false,
  });
  await act(async () =>
    useSessions.setState({
      lists: {
        [projectId]: [
          summary('older', '较早会话', '2026-11-20T12:00:00Z', projectId),
          summary('latest', '最近会话', '2026-11-21T12:00:00Z', projectId),
        ],
        general: [summary('general', '通用会话', '2026-11-21T13:00:00Z', null)],
      },
    }),
  );
  expect(tabs()).toEqual(['建议', '近期', '说明', '文件']);
  await act(async () => panel.querySelectorAll('button')[1]!.click());
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="近期会话"] button')];
  expect(rows.map((row) => row.title)).toEqual(['最近会话', '较早会话']);
  await act(async () => rows[0]!.click());
  expect(useNavigationStore.getState().projectId).toBe(projectId);
  expect(useWorkbenchLayout.getState().pendingReveal?.tabId).toBe('chat:latest');
});

describe('会话命令', () => {
  const sendText = async (text: string) => {
    await act(async () => useChatDrafts.getState().update('first', { prompt: text }));
    await act(async () =>
      host.querySelectorAll('button').forEach((button) => {
        if (button.textContent === '发送') button.click();
      }),
    );
  };

  it('悬浮聊天排队时支持直接插入、取消和编辑，完成一次只发送一条', async () => {
    const ask = vi.spyOn(api, 'agent:ask');
    useSessions.getState().putChat('first', {
      ...emptyChat('first'),
      running: true,
      goal: { objective: '校对', rounds: 1, maxRounds: 256, status: 'active' },
    });
    await act(async () => root.render(<Session floating />));
    const click = async (label: string, index = 0) =>
      act(async () =>
        host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)[index]!.click(),
      );
    const finish = async (status: string) =>
      act(async () => {
        for (const notify of runListeners) notify({ sessionId: 'first', runId: 'run', status });
      });
    for (const prompt of ['第一条', '提前发', '丢弃', '最后一条']) {
      await act(async () => useChatDrafts.getState().update('first', { prompt }));
      await click('排队');
    }
    await act(async () => useChatDrafts.getState().update('first', { prompt: '未发草稿' }));
    expect(ask).not.toHaveBeenCalled();
    await click('展开查看目标');
    expect(host.querySelector('[aria-label="对话消息"]')).toBeTruthy();
    await click('收起会话记录');
    await click('展开查看排队消息');
    expect(host.querySelector('[aria-label="对话消息"]')).toBeTruthy();
    await click('取消排队', 2);
    await click('直接发送', 1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ text: '提前发' }));
    await click('编辑排队消息');
    const field = host.querySelector<HTMLTextAreaElement>('[aria-label="排队消息描述"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        '修改后',
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await finish('completed');
    expect(ask).toHaveBeenCalledTimes(1);
    await click('保存排队消息');
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: '修改后' }));
    await finish('stopped');
    expect(ask).toHaveBeenCalledTimes(2);
    await finish('completed');
    expect(ask).toHaveBeenCalledTimes(3);
    expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: '最后一条' }));
    expect(useChatDrafts.getState().drafts.first?.prompt).toBe('未发草稿');
  });

  it('悬浮聊天运行中可以原地编辑目标和暂停，目标操作保留插话草稿', async () => {
    const goal = { objective: '校对', rounds: 1, maxRounds: 256 };
    const runCommand = vi.fn(async ({ args }: { args: string }) => ({
      ...emptyChat('first'),
      running: args === 'resume' || args.startsWith('edit '),
      goal: { ...goal, status: args === 'pause' ? 'paused' : 'active' },
    }));
    api['agent:run-command'] = runCommand;
    useSessions.getState().putChat('first', {
      ...emptyChat('first'),
      running: true,
      goal: { ...goal, status: 'active' },
    });
    await act(async () => root.render(<Session floating />));
    await act(async () => useChatDrafts.getState().update('first', { prompt: '下一条' }));
    const click = async (label: string) =>
      act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    await click('展开查看目标');
    const goalField = () => host.querySelector<HTMLTextAreaElement>('[aria-label="目标描述"]');
    const changeGoal = async (value: string) =>
      act(async () => {
        const field = goalField()!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await click('编辑目标');
    await changeGoal('放弃这次编辑');
    await click('取消编辑目标');
    await click('编辑目标');
    expect(goalField()?.value).toBe(goal.objective);
    await click('保存目标');
    await click('编辑目标');
    await changeGoal(`  ${goal.objective}  `);
    await click('保存目标');
    expect(runCommand).not.toHaveBeenCalled();
    await click('编辑目标');
    await changeGoal('  校对全文  ');
    await click('保存目标');
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenLastCalledWith({
      sessionId: 'first',
      name: 'goal',
      args: 'edit 校对全文',
    });
    await click('暂停目标');
    expect(runCommand).toHaveBeenCalledWith({ sessionId: 'first', name: 'goal', args: 'pause' });
    await click('继续目标');
    expect(runCommand).toHaveBeenLastCalledWith({
      sessionId: 'first',
      name: 'goal',
      args: 'resume',
    });
    await click('清除目标');
    expect(runCommand).toHaveBeenLastCalledWith({
      sessionId: 'first',
      name: 'goal',
      args: 'clear',
    });
    expect(useChatDrafts.getState().drafts.first?.prompt).toBe('下一条');
  });

  it('/name 走命令通道、不发给模型，改完重读会话列表让标题生效', async () => {
    const runCommand = vi.fn(async () => [
      { input: '/name 课程周报', reply: '已将对话重命名为「课程周报」。', sentAt: 1, repliedAt: 2 },
    ]);
    api['chat:runLocalCommand'] = runCommand;
    const ask = vi.spyOn(api, 'agent:ask');
    await act(async () => root.render(<Session />));
    const list = vi.spyOn(api, 'chat:listSessions');
    await sendText('  /name  课程周报  ');
    expect(runCommand).toHaveBeenCalledWith({
      sessionId: 'first',
      name: 'name',
      args: '课程周报',
    });
    expect(ask).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledWith({ projectId: null });
    expect(useChatDrafts.getState().drafts.first?.prompt ?? '').toBe('');
    expect(host.querySelector('[aria-label="对话消息"]')?.textContent).toContain(
      '已将对话重命名为「课程周报」。',
    );
  });

  it('命令失败时将原因作为回复显示', async () => {
    api['chat:runLocalCommand'] = vi.fn(async () => [
      {
        input: '/compact 保留结论',
        reply: '对话还太短，没有可压缩的内容',
        sentAt: 1,
        repliedAt: 2,
      },
    ]);
    await act(async () => root.render(<Session />));
    await sendText('/compact 保留结论');
    expect(host.querySelector('[aria-label="对话消息"]')?.textContent).toContain(
      '对话还太短，没有可压缩的内容',
    );
  });

  it('只是以 / 开头、不是命令的文字照常发给模型', async () => {
    const runCommand = vi.fn();
    api['chat:runLocalCommand'] = runCommand;
    const ask = vi.spyOn(api, 'agent:ask');
    await act(async () => root.render(<Session />));
    await sendText('/compactor 是什么');
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'first', text: '/compactor 是什么' }),
    );
    expect(runCommand).not.toHaveBeenCalled();
  });
});
