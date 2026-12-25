// @vitest-environment jsdom
import { act, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  ChatMediaView,
  ContextUsageView,
  PermissionMode,
} from '../../../../../src/core/protocol/agent';
import { chatImageToken } from '../../../../../src/core/protocol/chat-input';

const replaceWithToken = vi.hoisted(() => vi.fn());

const bridge = vi.hoisted(() => {
  const bridge = {
    invoke: (_channel: string, _input: unknown): Promise<unknown> => Promise.resolve(undefined),
  };
  window.nisyro = {
    bridge: {
      invoke: (channel: string, input: unknown) => bridge.invoke(channel, input),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.nisyro>;
  return bridge;
});
import {
  ChatComposer,
  cacheHitRateText,
} from '../../../../../src/modules/chat/view/composer/ChatComposer';
import {
  defaultSendShortcuts,
  useSendShortcuts,
} from '../../../../../src/modules/chat/view/composer/send-shortcuts';
import type { ComposerEditor } from '../../../../../src/modules/chat/view/composer/ComposerEditor';
import { ChatTabSourceProvider } from '../../../../../src/modules/chat/view/ChatSource';
import type {
  ChatDraftComment,
  ChatReference,
} from '../../../../../src/modules/chat/view/composer/drafts';
import { chatClient } from '../../../../../src/modules/chat/view/client';
import { setChatMediaPreview } from '../../../../../src/modules/chat/view/reply/media';

vi.mock('../../../../../src/modules/chat/view/composer/ComposerEditor', () => ({
  ComposerEditor: ({
    value,
    onChange,
    onCaret,
    handleRef,
    tokens = [],
  }: ComponentProps<typeof ComposerEditor>) => {
    const [attach] = useState(() => (element: HTMLTextAreaElement | null) => {
      if (!element) return;
      const replace = (from: number, to: number, text: string) =>
        onChange(`${element.value.slice(0, from)}${text}${element.value.slice(to)}`, tokens);
      handleRef.current = {
        focus: () => {},
        insertAt: (pos, text) => replace(pos, pos, text),
        replaceWithToken,
        replaceRange: replace,
        selectionStart: () => element.value.length,
      };
      return () => {
        handleRef.current = null;
      };
    });
    return (
      <textarea
        aria-label="发送给助手"
        ref={attach}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next, tokens);
          onCaret(next, next.length);
        }}
        value={value}
      />
    );
  },
}));

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function Harness({
  contextUsage,
  busy = false,
  sidechat = false,
  hero = false,
  embedded = false,
  newSession = false,
  initialValue = '',
  initialAttachments = [],
  initialComments = [],
  referenceOptions = [],
  onAddReferenceFolder,
  onPermissionMode,
  onEffortSelect = () => {},
  effortLevels = [],
  sessionId,
  onSend = () => {},
  onResume,
}: {
  onSend?: () => void;
  onResume?: () => void;
  busy?: boolean;
  sidechat?: boolean;
  hero?: boolean;
  embedded?: boolean;
  newSession?: boolean;
  initialValue?: string;
  initialAttachments?: ChatMediaView[];
  initialComments?: ChatDraftComment[];
  referenceOptions?: ChatReference[];
  onAddReferenceFolder?: (path: string) => void;
  onPermissionMode?: (mode: PermissionMode) => void;
  onEffortSelect?: (level: string) => void;
  effortLevels?: string[];
  sessionId?: string;
  contextUsage: ContextUsageView;
}) {
  const [value, setValue] = useState(initialValue);
  const [attachments, setAttachments] = useState(initialAttachments);
  const [comments, setComments] = useState(initialComments);
  return (
    <QueryClientProvider client={queryClient}>
      <ChatComposer
        attachments={attachments}
        comments={comments}
        onCommentsChange={setComments}
        busy={busy}
        sidechat={sidechat}
        sessionId={sessionId}
        hero={hero}
        embedded={embedded}
        newSession={newSession}
        configured
        context={null}
        contextUsage={contextUsage}
        effort={null}
        effortLevels={effortLevels}
        model="test-model"
        onAddAttachmentView={(view) => setAttachments((current) => [...current, view])}
        onAddReferenceFolder={onAddReferenceFolder}
        onChange={setValue}
        onEffortSelect={onEffortSelect}
        onModelSelect={() => {}}
        permissionMode={onPermissionMode ? 'approval' : null}
        onPermissionMode={onPermissionMode}
        onRemoveAttachment={(id) =>
          setAttachments((current) => current.filter((item) => item.id !== id))
        }
        onSend={onSend}
        onResume={onResume}
        onStop={() => {}}
        referenceOptions={referenceOptions}
        value={value}
      />
    </QueryClientProvider>
  );
}

const usage = (patch: Partial<ContextUsageView> = {}): ContextUsageView => ({
  tokens: 12000,
  contextWindow: 200000,
  percent: 6,
  ...patch,
});

it('shows a region as one image selection card and removes its image and comment together', async () => {
  const image = { id: '00000000-0000-4000-8000-000000000001', name: 'region.png' };
  await act(async () =>
    root.render(
      <Harness
        contextUsage={usage()}
        initialValue={chatImageToken(image.id, image.name)}
        initialComments={[{ quote: 'slides.pptx, slide 2', comment: '', image }]}
      />,
    ),
  );
  expect(host.querySelectorAll('img[alt="region.png"]')).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="移除评论"]')!.click());
  expect(host.querySelector('img[alt="region.png"]')).toBeNull();
  expect(host.querySelector('textarea')?.value).toBe('');
});

function typeText(text: string) {
  const editor = host.querySelector<HTMLTextAreaElement>('textarea')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(editor, text);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('悬浮聊天在单行合并权限和思考强度，换行恢复独立入口', async () => {
  const onPermissionMode = vi.fn();
  const onEffortSelect = vi.fn();
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  await act(async () =>
    root.render(
      <Harness
        contextUsage={usage()}
        embedded
        effortLevels={['low', 'high']}
        onEffortSelect={onEffortSelect}
        onPermissionMode={onPermissionMode}
      />,
    ),
  );

  const compact = button('权限与思考强度')!;
  expect(button('Agent 权限')).toBeNull();
  expect(button('思考强度')).toBeNull();
  await act(async () => compact.click());

  const permission = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((item) => item.textContent?.includes('权限') && item.textContent.includes('请求批准'))!;
  const panel = permission.closest('[role="dialog"]')!;
  await act(async () => permission.click());
  expect(panel.textContent).not.toContain('Test-model');
  const plan = [...panel.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
    (item) => item.textContent === '计划模式',
  )!;
  await act(async () => plan.click());
  expect(onPermissionMode).toHaveBeenCalledWith('plan');

  const modelAndEffort = [...panel.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.includes('Test-model') && item.textContent.includes('low'),
  );
  expect(modelAndEffort).toBeDefined();
  await act(async () => modelAndEffort!.click());
  expect(document.querySelector('button[aria-label="选择模型"]')).not.toBeNull();
  const slider = document.querySelector('[role="slider"][aria-label="思考强度"]')!;
  await act(async () => {
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(onEffortSelect).toHaveBeenCalledWith('high');

  typeText('第一行\n第二行');
  expect(button('权限与思考强度')).toBeNull();
  expect(button('Agent 权限')).not.toBeNull();
  expect(button('思考强度')).not.toBeNull();

  typeText('第一行');
  expect(button('权限与思考强度')).not.toBeNull();
});

it('按中文或英文查找会话命令，选中后写入带斜杠的中文命令', async () => {
  queryClient.setQueryDefaults(['settings', 'commands'], { staleTime: Infinity });
  queryClient.setQueryData(['settings', 'commands'], []);
  await act(async () => root.render(<Harness contextUsage={usage()} />));
  typeText('/auto');
  const option = () => document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!;
  expect(option().textContent).toContain('自动压缩');
  act(() => option().click());
  expect(host.querySelector('textarea')?.value).toBe('/自动压缩 ');

  typeText('/计');
  act(() => option().click());
  expect(host.querySelector('textarea')?.value).toBe('/计划 ');
});

it('从命令菜单打开连接器时无需发送', async () => {
  queryClient.setQueryDefaults(['settings', 'commands'], { staleTime: Infinity });
  queryClient.setQueryData(['settings', 'commands'], []);
  const navigate = vi.fn(() => true);
  const onSend = vi.fn();
  await act(async () =>
    root.render(
      <ChatTabSourceProvider
        source={{
          navigate,
          opensLink: () => false,
          workbench: { open() {}, openDocument() {}, close() {} },
        }}
      >
        <Harness contextUsage={usage()} newSession onSend={onSend} />
      </ChatTabSourceProvider>,
    ),
  );
  typeText('/conn');
  act(() => document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!.click());
  expect(navigate).toHaveBeenCalledWith({ page: 'connectors' });
  expect(onSend).not.toHaveBeenCalled();
  expect(host.querySelector('textarea')?.value).toBe('');
});

it('@ 入口分组，并复用现有的会话引用和资料选择器', async () => {
  queryClient.setQueryDefaults(['settings', 'commands'], { staleTime: Infinity });
  queryClient.setQueryData(['settings', 'commands'], []);
  const pickFolder = vi.spyOn(chatClient, 'pickReferenceFolder').mockResolvedValue('D:/学习 资料/');
  const onAddReferenceFolder = vi.fn();
  await act(async () =>
    root.render(
      <ChatTabSourceProvider
        source={{
          navigate: () => false,
          opensLink: () => false,
          workbench: { open() {}, openDocument() {}, close() {} },
          LibraryPicker: ({ open }) => open && <div role="dialog" aria-label="资料空间" />,
        }}
      >
        <Harness
          contextUsage={usage()}
          onAddReferenceFolder={onAddReferenceFolder}
          sessionId="00000000-0000-4000-8000-000000000012"
          referenceOptions={[
            { key: 'docs/readme.md', title: 'docs/readme.md' },
            { key: 'D:/已选文件夹/', title: 'D:/已选文件夹/' },
            { key: 'session-1', title: '学习计划', session: true },
          ]}
        />
      </ChatTabSourceProvider>,
    ),
  );
  const option = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find(
      (item) => item.textContent === name,
    )!;
  typeText('@');
  expect(
    [...document.querySelectorAll('[role="listbox"] [role="group"]')].map((group) =>
      group.getAttribute('aria-label'),
    ),
  ).toEqual(['添加文件', '会话', '本地文件']);
  expect(document.querySelector('[aria-label="本地文件"]')?.textContent).toContain('readme.md');
  expect(document.querySelector('[aria-label="本地文件"]')?.textContent).not.toContain(
    '已选文件夹',
  );
  act(() => option('学习计划').click());
  expect(host.querySelector('textarea')?.value).toBe('@学习计划 ');

  typeText('继续看 @');
  await act(async () => option('添加本地文件夹').click());
  expect(pickFolder).toHaveBeenCalledOnce();
  expect(onAddReferenceFolder).toHaveBeenCalledWith('D:/学习 资料/');
  expect(host.querySelector('textarea')?.value).toBe('继续看 @D:/学习 资料/ ');

  typeText('@');
  act(() => option('从资料空间添加').click());
  expect(document.querySelector('[role="dialog"][aria-label="资料空间"]')).not.toBeNull();
});

it('新对话在内置指令后列出自定义指令，选中后填入提示词', async () => {
  const onSend = vi.fn();
  const prompt = '总结';
  queryClient.setQueryDefaults(['settings', 'commands'], { staleTime: Infinity });
  queryClient.setQueryData(['settings', 'commands'], [{ id: 'custom', name: '摘要', prompt }]);
  await act(async () => root.render(<Harness contextUsage={usage()} newSession onSend={onSend} />));
  typeText('/');
  const options = [
    ...document.querySelectorAll<HTMLElement>('[aria-label="命令"] [role="option"]'),
  ];
  expect(options).toHaveLength(6);
  for (const [index, name] of [
    '连接器管理',
    '目标',
    '计划',
    '代码审查',
    '自动压缩',
    '摘要',
  ].entries())
    expect(options[index]?.textContent).toContain(name);

  act(() => options.at(-1)!.click());
  expect(host.querySelector('textarea')?.value).toBe(prompt);
  expect(onSend).not.toHaveBeenCalled();
});

it('斜杠菜单按类型分组，并把连接器和技能作为原生 token 插入', async () => {
  const gmail = { slug: 'gmail', name: 'Gmail', logo: 'https://example.test/gmail.png' };
  queryClient.setQueryDefaults([], { staleTime: Infinity });
  queryClient.setQueryData(['settings', 'commands'], []);
  queryClient.setQueryData(['connectors', 'status'], {
    active: 'pipedream',
    configured: { composio: false, pipedream: true },
  });
  queryClient.setQueryData(
    ['connectors', 'pipedream', 'accounts'],
    [{ status: 'ACTIVE', toolkit: { slug: gmail.slug } }],
  );
  queryClient.setQueryData(['connectors', 'pipedream', 'catalog'], [gmail]);
  queryClient.setQueryData(
    ['capabilities', 'skills'],
    [
      { name: 'pdf', description: '读取 PDF 文档', enabled: true, origin: 'user' },
      { name: 'office', enabled: false, origin: 'builtin' },
      { name: 'project-only', enabled: true, origin: 'project', group: { id: 'another-project' } },
    ],
  );
  await act(async () => root.render(<Harness contextUsage={usage()} />));

  const labels = () =>
    [...document.querySelectorAll('[role="listbox"] [role="group"]')].map((group) =>
      group.getAttribute('aria-label'),
    );
  const option = () => document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!;
  typeText('/');
  expect(labels()).toEqual(['命令', '连接器', '技能']);
  expect(document.querySelectorAll('[aria-label="技能"] [role="option"]')).toHaveLength(1);

  typeText('查看 /gm');
  expect(labels()).toEqual(['连接器']);
  act(() => option().click());
  expect(replaceWithToken).toHaveBeenLastCalledWith(3, 6, {
    kind: 'connector',
    provider: 'pipedream',
    ...gmail,
  });

  typeText('/pdf');
  expect(labels()).toEqual(['技能']);
  expect(option().textContent).toContain('读取 PDF 文档');
  act(() => option().click());
  expect(replaceWithToken).toHaveBeenLastCalledWith(0, 4, {
    kind: 'skill',
    name: 'pdf',
    origin: 'user',
  });
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.scrollIntoView = () => {};
  const inertObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.stubGlobal('ResizeObserver', inertObserver);
  vi.stubGlobal('IntersectionObserver', inertObserver);
  notifyManager.setScheduler(queueMicrotask);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.nisyro;
});

it('命中率文本只在拿到两个累计字段且分母大于 0 时才算数，其余留空', () => {
  expect(cacheHitRateText(usage())).toBe('—');
  expect(cacheHitRateText(usage({ inputTokens: 100 }))).toBe('—');
  expect(cacheHitRateText(usage({ cachedTokens: 100 }))).toBe('—');
  expect(cacheHitRateText(usage({ inputTokens: 0, cachedTokens: 0 }))).toBe('—');
  expect(cacheHitRateText(usage({ inputTokens: 1000, cachedTokens: 0 }))).toBe('0.0%');
  expect(cacheHitRateText(usage({ inputTokens: 1, cachedTokens: 2 }))).toBe('66.7%');
});

it('停止后空输入框可继续任务，输入新内容优先发送，清空后可再次继续', async () => {
  const onSend = vi.fn();
  const onResume = vi.fn();
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const render = (busy: boolean) =>
    act(async () =>
      root.render(
        <Harness busy={busy} onSend={onSend} onResume={onResume} contextUsage={usage()} />,
      ),
    );
  await render(false);
  expect(button('继续任务')?.disabled).toBe(false);
  typeText('换个方向');
  expect(button('继续任务')).toBeNull();
  button('发送')!.click();
  expect(onSend).toHaveBeenCalledWith('insert');
  expect(onResume).not.toHaveBeenCalled();
  typeText('');
  button('继续任务')!.click();
  expect(onResume).toHaveBeenCalledOnce();
  expect(onSend).toHaveBeenCalledOnce();
  await render(true);
  expect(button('继续任务')).toBeNull();
  expect(button('停止执行')).not.toBeNull();
});

it('运行中唯一的发送按钮按配置插入或排队，清空后变回停止，旁问运行中始终是停止', async () => {
  const onSend = vi.fn();
  const button = () => {
    const actions = host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="插入"], button[aria-label="排队"], button[aria-label="停止执行"]',
    );
    expect(actions).toHaveLength(1);
    return actions[0]!;
  };
  await act(async () => root.render(<Harness busy onSend={onSend} contextUsage={usage()} />));
  expect(button().getAttribute('aria-label')).toBe('停止执行');
  typeText('顺便看一下 B');
  button().click();
  expect(onSend.mock.calls).toEqual([['insert']]);
  try {
    await act(() => useSendShortcuts.setState({ queueKey: 'Enter' }));
    button().click();
    expect(onSend.mock.calls).toEqual([['insert'], ['queue']]);
  } finally {
    await act(() => useSendShortcuts.setState(defaultSendShortcuts));
  }
  typeText('');
  expect(button().getAttribute('aria-label')).toBe('停止执行');

  await act(async () => root.render(<Harness busy contextUsage={usage()} sidechat />));
  typeText('顺便问一句');
  expect(button().getAttribute('aria-label')).toBe('停止执行');
});

it('图片和文件共用附件栏，清空文字后仍可发送，叉号只移除对应附件', async () => {
  const first = 'f9c8e31f-1ec6-4b27-92db-88dd7f2018b2';
  const second = 'b5b6a501-02ef-4d3f-abb4-8a4bd855b8ea';
  setChatMediaPreview(first, 'https://example.test/first.png');
  setChatMediaPreview(second, 'https://example.test/second.png');
  const initialValue = `AB${chatImageToken(first, '第一张.png')}CD${chatImageToken(second, '第二张.png')}`;
  const remove = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="移除图片 ${name}"]`);
  const send = () => host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
  const file: ChatMediaView = {
    id: 'file',
    name: 'main-1.json',
    size: 407,
    kind: 'attachment',
    previewUrl: null,
  };

  await act(async () =>
    root.render(
      <Harness contextUsage={usage()} initialAttachments={[file]} initialValue={initialValue} />,
    ),
  );
  expect(host.querySelector('textarea')?.value).toBe('ABCD');
  typeText('');
  expect(send().disabled).toBe(false);
  const rail = host.querySelector('[aria-label="待发送附件"]')!;
  expect(rail.querySelectorAll('img')).toHaveLength(2);
  const removeFile = rail.querySelector<HTMLButtonElement>(
    'button[aria-label="移除附件 main-1.json"]',
  )!;
  act(() => removeFile.click());
  expect(rail.contains(removeFile)).toBe(false);
  expect(rail.querySelectorAll('img')).toHaveLength(2);

  act(() => remove('第一张.png')!.click());
  expect(remove('第一张.png')).toBeNull();
  expect(send().disabled).toBe(false);
  act(() => remove('第二张.png')!.click());
  expect(send().disabled).toBe(true);
});

it('附件添加完成前显示加载卡片并拦截发送，相同内容不会重复添加', async () => {
  let finishStage!: () => void;
  const stageMedia = vi.fn(
    ({ name }: { name: string }) =>
      new Promise<ChatMediaView>((resolve) => {
        finishStage = () =>
          resolve({ id: crypto.randomUUID(), name, size: 5, kind: 'attachment', previewUrl: null });
      }),
  );
  window.nisyro = {} as NonNullable<typeof window.nisyro>;
  vi.spyOn(bridge, 'invoke').mockImplementation((channel, input) =>
    channel === 'agent:stage-media'
      ? stageMedia(input as { name: string })
      : Promise.resolve(undefined),
  );
  const onSend = vi.fn();
  const addFile = (name: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['hello'], name, { type: 'text/plain' })],
    });
    return act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const send = () => host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
  await act(async () => root.render(<Harness contextUsage={usage()} onSend={onSend} />));

  await addFile('notes.txt');
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  act(() => send().click());
  expect(onSend).not.toHaveBeenCalled();
  expect(host.textContent).toContain('附件仍在添加');

  await vi.waitFor(async () => {
    await act(async () => {});
    expect(stageMedia).toHaveBeenCalled();
  });
  await act(async () => finishStage());
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  await addFile('copy.txt');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain('已添加相同内容的附件');
  });
  expect(stageMedia).toHaveBeenCalledTimes(1);
  act(() => send().click());
  expect(onSend).toHaveBeenCalledTimes(1);
});

it('新对话只建议可用的 Agent 操作，点击时将任务写入聊天草稿', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const webSearchKey = ['capabilities', 'webSearchOptions'];
  const entries = [{ id: 'search-id', name: 'Search', provider: 'brave' }];
  queryClient.setQueryDefaults(['capabilities'], { staleTime: Infinity });
  queryClient.setQueryData(['capabilities', 'builtin'], [{ name: 'web_fetch', enabled: true }]);
  queryClient.setQueryData(['capabilities', 'skills'], []);
  queryClient.setQueryData(webSearchKey, { entries, selectedId: null });
  queryClient.setQueryDefaults(['connectors'], { staleTime: Infinity });
  queryClient.setQueryData(['connectors', 'status'], {
    active: 'pipedream',
    configured: { composio: false, pipedream: true },
  });
  queryClient.setQueryData(
    ['connectors', 'pipedream', 'catalog'],
    ['gmail', 'googlecalendar', 'slack', 'notion'].map((slug) => ({
      slug,
      name: slug,
      logo: `https://example.test/${slug}.png`,
    })),
  );
  queryClient.setQueryData(
    ['connectors', 'pipedream', 'accounts'],
    [
      { id: 'gmail', status: 'ACTIVE', toolkit: { slug: 'gmail' } },
      { id: 'calendar', status: 'INITIATED', toolkit: { slug: 'googlecalendar' } },
    ],
  );
  const action = (label: string) =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === label);

  await act(async () => root.render(<Harness contextUsage={usage()} hero />));
  expect(action('总结网页')).toBeDefined();
  expect(action('查看 Gmail 未读邮件')).toBeDefined();
  expect(action('查看今日日程')).toBeUndefined();
  expect(action('搜索网络')).toBeUndefined();

  act(() => action('查看 Gmail 未读邮件')!.click());
  expect(replaceWithToken).toHaveBeenLastCalledWith(0, 0, {
    kind: 'connector',
    provider: 'pipedream',
    slug: 'gmail',
    name: 'gmail',
    logo: 'https://example.test/gmail.png',
  });
  expect(host.querySelector('textarea')?.value).toBe(
    '帮我查看 Gmail 最近的未读邮件，并列出需要处理的事项。',
  );
  typeText('');

  await act(async () =>
    queryClient.setQueryData(webSearchKey, { entries, selectedId: 'search-id' }),
  );
  act(() => action('搜索网络')!.click());
  expect(host.querySelector('textarea')?.value).toBe('请联网搜索：');
  typeText('');

  await act(async () =>
    queryClient.setQueryData(
      ['connectors', 'pipedream', 'accounts'],
      ['gmail', 'googlecalendar', 'slack', 'notion'].map((slug) => ({
        id: slug,
        status: 'ACTIVE',
        toolkit: { slug },
      })),
    ),
  );
  expect(
    ['查看 Gmail 未读邮件', '查看今日日程', '搜索 Slack 消息', '查找 Notion 页面'].filter(action),
  ).toHaveLength(3);
  expect(action('搜索网络')).toBeUndefined();
});

it('新对话的技能建议附带技能 token，并过滤未启用技能', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  queryClient.setQueryDefaults(['capabilities'], { staleTime: Infinity });
  queryClient.setQueryData(['capabilities', 'builtin'], []);
  queryClient.setQueryData(
    ['capabilities', 'skills'],
    ['deploy-site', 'schedule', 'docx'].map((name, index) => ({
      id: name,
      name,
      description: '',
      enabled: index < 2,
      origin: 'builtin',
      path: name,
    })),
  );
  const action = (label: string) =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === label);

  await act(async () => root.render(<Harness contextUsage={usage()} hero />));
  expect(action('制作并发布网站')).toBeDefined();
  expect(action('做一个个人主页')).toBeDefined();
  expect(action('创建定时任务')).toBeDefined();
  expect(action('写一份 Word 文档')).toBeUndefined();

  act(() => action('制作并发布网站')!.click());
  expect(replaceWithToken).toHaveBeenLastCalledWith(0, 0, {
    kind: 'skill',
    name: 'deploy-site',
    origin: 'builtin',
  });
  expect(host.querySelector('textarea')?.value).toBe(
    '帮我做一个网站并发布。先问我想做什么样的网站、给谁看、要放哪些内容，再动手。',
  );
});
