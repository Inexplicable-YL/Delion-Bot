// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceEntry, WorkspaceState } from '../../../../src/modules/workspace/contract';
import { useWorkspaceStore, workspaceClient } from '../../../../src/modules/workspace/view';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';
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
  sourceId: null,
  path: 'D:/code/ChangYo',
  updatedAt: '2026-10-09T00:00:00.000Z',
};

const workspace: WorkspaceState = { entries: [project], directory: 'D:/code' };

function seed(view: 'home' | 'workbench' | 'settings', projectId: string | null): void {
  useNavigationStore.setState({ view, target: null, projectId, backStack: [], forwardStack: [] });
  localStorage.clear();
}

beforeEach(() => {
  useWorkspaceStore.setState({ workspace, loaded: true, error: null });
});

describe('打开回复引用的文件', () => {
  const path = 'D:/code/readme.md';
  const fileTab = `document:${path}`;
  const groups = () => walkGroups(useWorkbenchLayout.getState().root);

  beforeEach(() => {
    seed('home', null);
    useWorkbenchLayout.setState({
      ...createDefaultLayout(),
      projectId: null,
      ready: false,
      pendingReveal: null,
      explorerAutoCollapsed: false,
    });
    usePreferences.setState({ workspaceSidebarCollapsed: false });
  });
  afterEach(async () => {
    await saveWorkbenchLayout();
  });

  it('从首页进入时等待项目布局，再把会话和文件分到两组', async () => {
    useMobileDrawer.getState().setDrawer('explorer');
    expect(useNavigationStore.getState().openReplyFile(path, 'session', 'p1')).toBe(true);
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(useMobileDrawer.getState().drawer).toBeNull();
    await useWorkbenchLayout.getState().init('p1');
    expect(groups().map((group) => group.active)).toEqual(['chat:session', fileTab]);
    expect(useWorkbenchLayout.getState().explorerAutoCollapsed).toBe(true);
    expect(usePreferences.getState().workspaceSidebarCollapsed).toBe(false);
    useNavigationStore.getState().goBack();
    expect(useWorkbenchLayout.getState().explorerAutoCollapsed).toBe(false);
  });

  it('重复从首页打开同一会话的引用时复用已有标签及分组', async () => {
    const navigation = useNavigationStore.getState();
    await useWorkbenchLayout.getState().init(null);
    navigation.openReplyFile(path, 'session', null);
    useWorkbenchLayout.getState().setMaximized(groups()[1]!.id);
    navigation.goBack();
    navigation.openReplyFile(path, 'session', null);
    expect(groups().map((group) => group.tabs)).toEqual([['chat:session'], [fileTab]]);
    expect(useWorkbenchLayout.getState().maximized).toBeNull();
  });

  it('工作台内仍在当前组打开文件并保留侧栏状态', async () => {
    seed('workbench', 'p1');
    await useWorkbenchLayout.getState().init('p1');
    useWorkbenchLayout.getState().openTab('chat:session');
    useNavigationStore.getState().openReplyFile(path, 'session', 'p1');
    expect(groups().map((group) => group.tabs)).toEqual([['chat:session', fileTab]]);
    expect(useWorkbenchLayout.getState().explorerAutoCollapsed).toBe(false);
  });

  it('HTML 引用复用同一个文档标签，不另开一个', async () => {
    seed('workbench', null);
    await useWorkbenchLayout.getState().init(null);
    const html = 'D:/code/report.HTML';
    useWorkbenchLayout.getState().openTab(`document:${html}`);

    expect(useNavigationStore.getState().openReplyFile(html, 'session', null)).toBe(true);
    expect(groups()[0]?.tabs).toEqual([`document:${html}`]);
    expect(groups()[0]?.active).toBe(`document:${html}`);
  });

  it('从首页打开改动审阅时进入工作台，会话与审阅分到两组', async () => {
    const reviewTab = 'review:turn';
    expect(useNavigationStore.getState().openBesideChat(reviewTab, 'session', null)).toBe(true);
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: null });
    await useWorkbenchLayout.getState().init(null);
    expect(groups().map((group) => group.active)).toEqual(['chat:session', reviewTab]);
  });

  it('首页引用已用条目 ID 打开的文件时复用该标签', async () => {
    useWorkspaceStore.setState({
      workspace: {
        ...workspace,
        entries: [
          ...workspace.entries,
          {
            id: 'saved-file',
            kind: 'file',
            name: 'readme.md',
            parentId: null,
            sourceId: null,
            updatedAt: '',
            path: 'D:\\CODE\\readme.md',
          },
        ],
      },
    });
    await useWorkbenchLayout.getState().init(null);
    useWorkbenchLayout.getState().openTab('document:saved-file');
    useNavigationStore.getState().openReplyFile(path, 'session', null);
    expect(groups().map((group) => group.tabs)).toEqual([['document:saved-file', 'chat:session']]);
    expect(groups()[0]?.active).toBe('document:saved-file');
  });
});

describe('导航历史', () => {
  it('离开项目工作台后，后退回到同一项目', () => {
    seed('workbench', 'p1');
    useNavigationStore.getState().navigate('home');
    expect(useNavigationStore.getState()).toMatchObject({ view: 'home', projectId: null });

    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(localStorage.getItem('delion.workspace.project')).toBe('p1');
  });

  it('同视图切换项目或资料时关闭抽屉并记录历史', () => {
    seed('workbench', 'p1');
    useMobileDrawer.getState().setDrawer('explorer');
    useNavigationStore.getState().openProject('');
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: null });
    expect(useMobileDrawer.getState().drawer).toBeNull();

    useMobileDrawer.getState().setDrawer('nav');
    useNavigationStore.getState().openProject('p1');
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
    expect(useMobileDrawer.getState().drawer).toBeNull();

    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: null });
    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'workbench', projectId: 'p1' });
  });

  it('前进回到离开后的视图，项目随之恢复', () => {
    seed('workbench', 'p1');
    useNavigationStore.getState().navigate('settings');
    useNavigationStore.getState().goBack();
    useNavigationStore.getState().goForward();
    expect(useNavigationStore.getState()).toMatchObject({ view: 'settings', projectId: 'p1' });
  });

  it('后退回到模块页面时带回离开时的跳转参数', () => {
    seed('home', null);
    useNavigationStore.getState().navigate({ page: 'todo', todoId: 't1' });
    useNavigationStore.getState().navigate('settings');
    useNavigationStore.getState().goBack();
    expect(useNavigationStore.getState()).toMatchObject({
      view: 'todo',
      target: { page: 'todo', todoId: 't1' },
    });
  });

  it('当前项目已删除时换池不记历史', () => {
    seed('workbench', 'p1');
    useWorkspaceStore.setState({ workspace: { ...workspace, entries: [] }, loaded: true });
    useNavigationStore.getState().openProject('');
    expect(useNavigationStore.getState().backStack).toEqual([]);
    expect(useNavigationStore.getState().projectId).toBeNull();
  });
});

describe('从首页进入工作台时的目录折叠', () => {
  const surface = document.createElement('div');

  function enterProject(surfaceWidth: number) {
    seed('home', null);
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
    surface.dataset.workbenchSurface = 'page';
    document.body.append(surface);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    surface.remove();
  });

  it('目录会让标签区窄于回复阅读宽度时临时折叠，不改偏好', () => {
    expect(enterProject(900)).toBe(true);
    expect(usePreferences.getState().workspaceSidebarCollapsed).toBe(false);
    useNavigationStore.getState().navigate('home');
    expect(useWorkbenchLayout.getState().explorerAutoCollapsed).toBe(false);
  });

  it('标签区足够宽时保留目录', () => {
    expect(enterProject(1400)).toBe(false);
  });

  async function enterLibraryWithChat(shared: WorkspaceEntry[]) {
    const list = vi.spyOn(workspaceClient, 'listLocalDirectory').mockResolvedValue(shared);
    seed('home', null);
    useWorkbenchLayout.setState({
      ...createDefaultLayout(),
      projectId: null,
      ready: false,
      explorerAutoCollapsed: false,
    });
    await useWorkbenchLayout.getState().init(null);
    useWorkbenchLayout.getState().openTab('chat:s1');
    usePreferences.setState({ workspaceSidebarCollapsed: false, workspaceSidebarWidth: 300 });
    Object.defineProperty(surface, 'clientWidth', { configurable: true, value: 1400 });
    useNavigationStore.getState().openProject('');
    await vi.waitFor(() =>
      expect(list).toHaveBeenCalledWith(`${workspace.directory}/chat-share/s1`),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    list.mockRestore();
    return useWorkbenchLayout.getState().explorerAutoCollapsed;
  }

  it('从首页进入资料时，可见会话没有共享文件则折叠目录', async () => {
    expect(await enterLibraryWithChat([])).toBe(true);
  });

  it('从首页进入资料时，可见会话有共享文件则保留目录', async () => {
    const file = { ...project, id: 'f', kind: 'file' as const, name: 'report.md' };
    expect(await enterLibraryWithChat([file])).toBe(false);
  });
});
