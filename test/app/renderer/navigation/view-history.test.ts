// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceEntry, WorkspaceState } from '../../../../src/modules/workspace/contract';
import { useWorkspaceStore, workspaceClient } from '../../../../src/modules/workspace/view';
import { useNavigationStore, type AppView } from '../../../../src/app/renderer/navigation/view';
import { useMobileDrawer } from '../../../../src/app/renderer/shell/mobile-drawer';
import { usePreferences } from '../../../../src/app/renderer/shell/preferences';
import {
  saveWorkbenchLayout,
  useWorkbenchLayout,
} from '../../../../src/app/renderer/workbench/layout-store';
import {
  createDefaultLayout,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';

const project: WorkspaceEntry = {
  id: 'p1',
  parentId: null,
  name: 'ChangYo',
  kind: 'project',
  path: 'D:/code/ChangYo',
  updatedAt: '2026-10-09T00:00:00.000Z',
};

const workspace: WorkspaceState = {
  entries: [project],
  directory: 'D:/code',
};

function seed(view: AppView, projectId: string | null, sessionId: string | null = null): void {
  useNavigationStore.setState({
    view,
    target: null,
    projectId,
    sessionId,
    backStack: [],
    forwardStack: [],
  });
  localStorage.clear();
}

beforeEach(() => {
  useWorkspaceStore.setState({ workspace, loaded: true, error: null });
  useWorkbenchLayout.setState({
    ...createDefaultLayout(),
    owner: null,
    ready: false,
    pendingReveal: null,
    explorerAutoCollapsed: false,
  });
});

afterEach(async () => {
  await saveWorkbenchLayout();
});

describe('打开回复引用的文件', () => {
  const path = 'D:/code/readme.md';
  const fileTab = `document:${path}`;
  const groups = () => walkGroups(useWorkbenchLayout.getState().root);

  beforeEach(() => usePreferences.setState({ workspaceSidebarCollapsed: false }));

  it('会话页里打开引用文件时放到聊天旁边，不盖住聊天', async () => {
    seed('chat', null, 's1');
    await useWorkbenchLayout.getState().init({ kind: 'session', id: 's1' });
    useWorkbenchLayout.getState().openTab('chat:s1');

    expect(useNavigationStore.getState().openReplyFile(path, 's1', null)).toBe(true);
    expect(groups().map((group) => group.active)).toEqual(['chat:s1', fileTab]);

    useWorkbenchLayout.getState().setMaximized(groups()[1]!.id);
    useNavigationStore.getState().openReplyFile(path, 's1', null);
    expect(groups().map((group) => group.tabs)).toEqual([['chat:s1'], [fileTab]]);
    expect(useWorkbenchLayout.getState().maximized).toBeNull();
  });

  it('项目工作台里仍在当前组打开文件', async () => {
    seed('workbench', 'p1');
    await useWorkbenchLayout.getState().init({ kind: 'project', id: 'p1' });
    useWorkbenchLayout.getState().openTab('chat:session');
    useNavigationStore.getState().openReplyFile(path, 'session', 'p1');
    expect(groups().map((group) => group.tabs)).toEqual([['chat:session', fileTab]]);
  });

  it('项目会话的引用在别处触发时进入该项目工作台', async () => {
    seed('settings', null);
    useMobileDrawer.getState().setDrawer('explorer');
    expect(useNavigationStore.getState().openReplyFile(path, 'session', 'p1')).toBe(true);
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(useMobileDrawer.getState().drawer).toBeNull();
    await useWorkbenchLayout.getState().init({ kind: 'project', id: 'p1' });
    expect(groups()[0]?.tabs).toEqual([fileTab]);
  });
});

describe('导航历史', () => {
  it('离开项目工作台后，后退回到同一项目', () => {
    seed('workbench', 'p1');
    useNavigationStore.getState().navigate('settings');
    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(localStorage.getItem('delion.workspace.project')).toBe('p1');
  });

  it('会话与项目之间切换时关闭抽屉并逐步后退', () => {
    seed('chat', null, 's1');
    useMobileDrawer.getState().setDrawer('explorer');
    useNavigationStore.getState().openProject('p1');
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(useMobileDrawer.getState().drawer).toBeNull();

    useNavigationStore.getState().navigate('sources');
    expect(useNavigationStore.getState().view).toBe('sources');

    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'chat', sessionId: 's1' });
    expect(useWorkbenchLayout.getState().pendingReveal?.tabId).toBe('chat:s1');
  });

  it('后退回到模块页面时带回离开时的跳转参数', () => {
    seed('chat', null, 's1');
    useNavigationStore.getState().navigate({ page: 'todo', todoId: 't1' });
    useNavigationStore.getState().navigate('settings');
    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({
      view: 'todo',
      target: { page: 'todo', todoId: 't1' },
    });
  });

  it('当前项目已删除时离开不记历史', () => {
    seed('workbench', 'p1');
    useWorkspaceStore.setState({ workspace: { ...workspace, entries: [] }, loaded: true });
    useNavigationStore.getState().navigate('sources');
    expect(useNavigationStore.getState().backStack).toEqual([]);
  });
});

describe('进入会话或项目时的目录折叠', () => {
  const surface = document.createElement('div');

  function enterProject(surfaceWidth: number, from: AppView = 'settings') {
    seed(from, null, from === 'chat' ? 's1' : null);
    useWorkbenchLayout.setState({ explorerAutoCollapsed: false });
    usePreferences.setState({ workspaceSidebarCollapsed: false, workspaceSidebarWidth: 300 });
    Object.defineProperty(surface, 'clientWidth', { configurable: true, value: surfaceWidth });
    useNavigationStore.getState().openProject('p1');
    return useWorkbenchLayout.getState().explorerAutoCollapsed;
  }

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    document.documentElement.style.setProperty('--container-reading', '45rem');
    document.documentElement.style.fontSize = '16px';
    surface.id = 'app-main';
    document.body.append(surface);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    surface.remove();
  });

  it('目录会让标签区窄于回复阅读宽度时临时折叠，不改偏好', () => {
    expect(enterProject(900)).toBe(true);
    expect(usePreferences.getState().workspaceSidebarCollapsed).toBe(false);
    useNavigationStore.getState().navigate('settings');
    expect(useWorkbenchLayout.getState().explorerAutoCollapsed).toBe(false);
  });

  it('不论从哪里进入，都按同一宽度规则决定', () => {
    expect(enterProject(1400)).toBe(false);
    expect(enterProject(900, 'chat')).toBe(true);
    expect(enterProject(1400, 'chat')).toBe(false);
  });

  async function enterSession(shared: WorkspaceEntry[]) {
    const list = vi.spyOn(workspaceClient, 'listLocalDirectory').mockResolvedValue(shared);
    seed('settings', null);
    usePreferences.setState({ workspaceSidebarCollapsed: false, workspaceSidebarWidth: 300 });
    Object.defineProperty(surface, 'clientWidth', { configurable: true, value: 1400 });
    useNavigationStore.getState().openChat('s1', null);
    await vi.waitFor(() =>
      expect(list).toHaveBeenCalledWith(`${workspace.directory}/chat-share/s1`),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    return useWorkbenchLayout.getState().explorerAutoCollapsed;
  }

  it('会话没有共享文件时折叠资料侧栏，有文件时保留', async () => {
    const { useSessions } = await import('../../../../src/modules/chat/view');
    useSessions.getState().putChat('s1', {
      sessionId: 's1',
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
    });
    expect(await enterSession([])).toBe(true);
    const file = { ...project, id: 'f', kind: 'file' as const, name: 'report.md' };
    expect(await enterSession([file])).toBe(false);
  });
});
