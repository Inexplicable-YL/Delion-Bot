// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../src/core/protocol/agent';

const { creates, savedLibraryLayout } = vi.hoisted(() => {
  const creates: Array<{ projectId: string | null }> = [];
  const savedLibraryLayout: { current: unknown } = { current: null };
  const handlers: Record<string, (input: never) => unknown> = {
    'workspace:layout': () => savedLibraryLayout.current,
    'agent:create-session': (input: { projectId: string | null }) => {
      creates.push(input);
      return emptyChat('new');
    },
    'chat:listSessions': () => [],
    'agent:open-session': ({ sessionId }: { sessionId: string }) =>
      useSessions.getState().chats[sessionId]!,
  };
  window.delionBot = {
    bridge: {
      invoke: async (channel: string, input: never) => handlers[channel]!(input),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  return { creates, savedLibraryLayout };
});
import { useSessions } from '../../../../src/modules/chat/view';
import {
  createDefaultLayout,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';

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

const groups = () => walkGroups(useWorkbenchLayout.getState().root);
const isActiveTab = (tabId: string) => groups().some((group) => group.active === tabId);

beforeEach(() => {
  creates.length = 0;
  useNavigationStore.setState({
    view: 'home',
    projectId: null,
    generalChat: null,
    backStack: [],
    forwardStack: [],
  });
  useSessions.setState({ chats: {}, lists: {} });
  useWorkbenchLayout.setState({
    ...createDefaultLayout(),
    projectId: null,
    ready: true,
    pendingReveal: null,
  });
});

it('资料工作台里新建对话就地开标签，不跳首页、不分屏', async () => {
  useNavigationStore.setState({ view: 'workbench', projectId: null });
  useWorkbenchLayout.getState().openTab('document:a');

  await useNavigationStore.getState().newChat(null);

  expect(useNavigationStore.getState().view).toBe('workbench');
  expect(isActiveTab('chat:new')).toBe(true);
  expect(useNavigationStore.getState().generalChat).toBeNull();
  expect(groups()).toHaveLength(1);
});

it('项目工作台里新建对话同样就地开标签', async () => {
  useNavigationStore.setState({ view: 'workbench', projectId: 'p1' });
  useWorkbenchLayout.setState({ projectId: 'p1' });

  await useNavigationStore.getState().newChat('p1');

  expect(useNavigationStore.getState().view).toBe('workbench');
  expect(useNavigationStore.getState().projectId).toBe('p1');
  expect(isActiveTab('chat:new')).toBe(true);
});

it('首页新建对话仍落在首页聊天', async () => {
  await useNavigationStore.getState().newChat(null);

  expect(useNavigationStore.getState().view).toBe('home');
  expect(useNavigationStore.getState().generalChat).toMatchObject({
    create: false,
    sessionId: 'new',
  });
  expect(useWorkbenchLayout.getState().pendingReveal).toBeNull();
  expect(groups().some((group) => group.tabs.some((tab) => tab.startsWith('chat:')))).toBe(false);
});

it('随聊已在资料标签中：从首页打开也切到资料里的那个标签', () => {
  useWorkbenchLayout.getState().openTab('chat:old');
  useWorkbenchLayout.getState().openTab('document:a');

  useNavigationStore.getState().openChat('old', null);

  expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: null });
  expect(isActiveTab('chat:old')).toBe(true);
  expect(useNavigationStore.getState().generalChat).toBeNull();
});

it('随聊不在资料标签中：即使身处资料也回首页聊天', () => {
  useNavigationStore.setState({ view: 'workbench', projectId: null });

  useNavigationStore.getState().openChat('old', null);

  expect(useNavigationStore.getState().view).toBe('home');
  expect(useNavigationStore.getState().generalChat?.sessionId).toBe('old');
  expect(groups().some((group) => group.tabs.includes('chat:old'))).toBe(false);
});

it('在项目工作台打开随聊时按已保存的资料布局决定去向', async () => {
  useNavigationStore.setState({ view: 'workbench', projectId: 'p1' });
  useWorkbenchLayout.setState({ projectId: 'p1' });
  savedLibraryLayout.current = {
    root: { type: 'group', id: 'primary', tabs: ['chat:old'], active: 'chat:old' },
    focus: 'primary',
    maximized: null,
  };

  useNavigationStore.getState().openChat('old', null);
  await vi.waitFor(() =>
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: null }),
  );

  savedLibraryLayout.current = null;
  useNavigationStore.setState({ view: 'workbench', projectId: 'p1' });
  useWorkbenchLayout.setState({ projectId: 'p1' });
  useNavigationStore.getState().openChat('other', null);
  await vi.waitFor(() => expect(useNavigationStore.getState().view).toBe('home'));
  expect(useNavigationStore.getState().generalChat?.sessionId).toBe('other');
});
