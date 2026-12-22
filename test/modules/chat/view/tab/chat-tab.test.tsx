// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';

const bridge = vi.hoisted(() => {
  const invoke = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue([]);
  window.nisyro = {
    bridge: { invoke, subscribe: () => () => {} },
  } as unknown as NonNullable<typeof window.nisyro>;
  return { invoke };
});

vi.mock('../../../../../src/modules/chat/view/thread/ChatThread', () => ({
  ChatThread: () => null,
}));
vi.mock('../../../../../src/modules/chat/view/thread/Markdown', () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../src/modules/chat/view/composer/ChatComposer', () => ({
  ChatComposer: () => <textarea aria-label="发送给助手" />,
}));

import { ChatTab } from '../../../../../src/modules/chat/view/tab/ChatTab';
import { useSessions } from '../../../../../src/modules/chat/view/session/sessions';

const sessionId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
const chat: WorkspaceChat = {
  sessionId,
  projectId: null,
  cwd: null,
  configured: true,
  running: true,
  providerId: null,
  providerName: null,
  model: 'test-model',
  modelUnavailable: false,
  effort: null,
  effortLevels: [],
  messages: [],
};

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  bridge.invoke.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useSessions.setState({ chats: { [sessionId]: chat }, permissions: { [sessionId]: [] } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

it.each([false, true])('计划审核替换输入框，提交决定后恢复输入（悬浮：%s）', async (floating) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ChatTab tabId={`chat:${sessionId}`} groupId="test-group" floating={floating} />
      </QueryClientProvider>,
    ),
  );
  expect(host.querySelector('textarea')).not.toBeNull();
  await act(async () =>
    useSessions.setState({
      permissions: {
        [sessionId]: [
          {
            id: requestId,
            kind: 'plan',
            title: '审核计划',
            fields: [{ label: '计划', value: '# Plan\nInspect the project.' }],
          },
        ],
      },
    }),
  );
  expect(host.querySelector('textarea')).toBeNull();
  const content = host.querySelector('[role="region"][aria-label="计划内容"]');
  expect(content).not.toBeNull();
  expect(content?.querySelector('button')).toBeNull();
  const option = host.querySelector<HTMLButtonElement>('[data-option]');
  expect(option).not.toBeNull();
  await act(async () => option!.click());
  expect(bridge.invoke).toHaveBeenCalledWith('chat:decidePermissionRequest', {
    sessionId,
    id: requestId,
    decision: 'once',
  });
  await act(async () => useSessions.setState({ permissions: { [sessionId]: [] } }));
  expect(host.querySelector('textarea')).not.toBeNull();
});

it('命令审批在选择授权范围前显示工作目录，展开后可逐项核实', async () => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ChatTab tabId={`chat:${sessionId}`} groupId="test-group" />
      </QueryClientProvider>,
    ),
  );
  const command = 'pwd';
  const directory = '/srv/project';
  await act(async () =>
    useSessions.setState({
      permissions: {
        [sessionId]: [
          {
            id: requestId,
            kind: 'command',
            title: '运行命令',
            fields: [
              { label: '命令', value: command },
              { label: '工作目录', value: directory },
            ],
          },
        ],
      },
    }),
  );
  const details = document.getElementById(`${requestId}-fields`)!;
  expect(host.querySelector('textarea')).toBeNull();
  expect(details.textContent).toContain(command);
  expect(details.textContent).toContain(directory);
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`button[aria-controls="${details.id}"]`)!.click(),
  );
  expect(details.querySelector('dl')?.textContent).toContain(directory);
});
