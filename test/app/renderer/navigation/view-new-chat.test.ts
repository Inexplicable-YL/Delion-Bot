// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../src/core/protocol/agent';

const { creates, nextId } = vi.hoisted(() => {
  const creates: Array<{ projectId: string | null }> = [];
  const nextId = { current: 'new' };
  const handlers: Record<string, (input: never) => unknown> = {
    'agent:create-session': (input: { projectId: string | null }) => {
      creates.push(input);
      return emptyChat(nextId.current, input.projectId);
    },
    'chat:listSessions': () => [],
    'workspace:layout': () => null,
    'workspace:saveLayout': () => undefined,
    'workspace:listLocalDirectory': () => [],
    'workspace:state': () => ({ entries: [], directory: '/data' }),
    'agent:open-session': ({ sessionId }: { sessionId: string }) =>
      useSessions.getState().chats[sessionId] ?? emptyChat(sessionId, null),
  };
  window.delionBot = {
    bridge: {
      invoke: async (channel: string, input: never) => handlers[channel]!(input),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  return { creates, nextId };
});
import { useSessions } from '../../../../src/modules/chat/view';
import {
  createDefaultLayout,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';

function emptyChat(sessionId: string, projectId: string | null): WorkspaceChat {
  return {
    sessionId,
    projectId,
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

const session = (id: string) => ({ kind: 'session' as const, id });
const tabs = () => walkGroups(useWorkbenchLayout.getState().root).flatMap((group) => group.tabs);

async function openGeneral(id: string) {
  useSessions.getState().putChat(id, emptyChat(id, null));
  useNavigationStore.getState().openChat(id, null);
  await enterSession(id);
}

async function enterSession(id: string) {
  await vi.waitFor(() =>
    expect(useNavigationStore.getState()).toMatchObject({ view: 'chat', sessionId: id }),
  );
  await useWorkbenchLayout.getState().init(session(id));
}

beforeEach(() => {
  creates.length = 0;
  nextId.current = 'new';
  useNavigationStore.setState({
    view: 'chat',
    target: null,
    projectId: null,
    sessionId: null,
    backStack: [],
    forwardStack: [],
  });
  useSessions.setState({ chats: {}, lists: {} });
  useWorkbenchLayout.setState({
    ...createDefaultLayout(),
    owner: null,
    ready: false,
    pendingReveal: null,
  });
});

it('首屏自动建一个随聊并进入它自己的标签栏，首屏不留在历史里', async () => {
  await useNavigationStore.getState().settleLanding();
  await enterSession('new');
  expect(creates).toEqual([{ projectId: null }]);
  expect(tabs()).toEqual(['chat:new']);
  expect(useNavigationStore.getState().backStack).toEqual([]);
});

it('新建随聊离开当前会话，后退回到原会话的标签栏', async () => {
  await openGeneral('old');
  useWorkbenchLayout.getState().openTab('document:/data/chat-share/old/a.md');

  await useNavigationStore.getState().newChat(null);
  await enterSession('new');
  expect(tabs()).toEqual(['chat:new']);

  useNavigationStore.getState().goBack();
  expect(useNavigationStore.getState().sessionId).toBe('old');
  await useWorkbenchLayout.getState().init(session('old'));
  expect(tabs()).toContain('chat:old');
});

it('项目工作台里新建对话就地开标签，不进入会话页', async () => {
  useNavigationStore.setState({ view: 'workbench', projectId: 'p1' });
  useWorkbenchLayout.setState({ owner: { kind: 'project', id: 'p1' }, ready: true });

  await useNavigationStore.getState().newChat('p1');

  expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
  expect(tabs()).toContain('chat:new');
});

it('打开随聊总是进入该会话自己的页面，不会塞进别的会话的标签栏', async () => {
  await openGeneral('current');
  useWorkbenchLayout.getState().openTab('document:/data/chat-share/current/a.md');

  await openGeneral('other');
  expect(tabs()).toEqual(['chat:other']);
});

it('子 Agent 会话在父会话的标签栏里打开在旁边', async () => {
  useSessions.getState().putChat('parent', emptyChat('parent', null));
  useSessions.getState().putChat('child', {
    ...emptyChat('child', null),
    subagent: { parentId: 'parent', description: '整理' },
  });

  useNavigationStore.getState().openChat('child', null);
  await enterSession('parent');
  expect(walkGroups(useWorkbenchLayout.getState().root).map((group) => group.active)).toEqual([
    'chat:parent',
    'chat:child',
  ]);
});

it('关闭会话自己的聊天标签即离开该会话，转到新聊天', async () => {
  await openGeneral('old');
  useWorkbenchLayout.getState().openTab('document:/data/chat-share/old/a.md');

  useWorkbenchLayout.getState().closeTab('chat:old', 'primary');
  await enterSession('new');
  expect(creates).toEqual([{ projectId: null }]);
  expect(useNavigationStore.getState().backStack.at(-1)).toMatchObject({ sessionId: 'old' });
});
