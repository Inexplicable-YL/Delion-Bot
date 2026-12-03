import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchLayout, WorkbenchOwner } from '../../../../src/core/protocol/workbench';
import {
  createDefaultLayout,
  findGroup,
  splitDepth,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';

const bridge = vi.hoisted(() => {
  const bridge = { invoke: vi.fn(), subscribe: () => () => {} };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { delionBot: { bridge } },
  });
  return bridge;
});
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';

const uuid = '00000000-0000-4000-8000-000000000002';
const project = (id: string): WorkbenchOwner => ({ kind: 'project', id });
const session = (id: string): WorkbenchOwner => ({ kind: 'session', id });

function installLayoutApi(get: (owner: WorkbenchOwner) => WorkbenchLayout | null) {
  const layout = vi.fn(async (owner: WorkbenchOwner) => get(owner));
  const save = vi.fn(async (_input: { owner: WorkbenchOwner; layout: WorkbenchLayout }) => {});
  bridge.invoke.mockImplementation((channel: string, input: never) =>
    channel === 'workspace:layout' ? layout(input) : save(input),
  );
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { delionBot: { bridge } },
  });
  return { layout, save };
}

function resetStore() {
  useWorkbenchLayout.setState({
    owner: null,
    root: createDefaultLayout().root,
    focus: 'primary',
    maximized: null,
    pendingReveal: null,
    ready: false,
  });
}

const groups = () => walkGroups(useWorkbenchLayout.getState().root);
const state = () => useWorkbenchLayout.getState();

beforeEach(() => {
  vi.useFakeTimers();
  resetStore();
});

afterEach(() => {
  vi.runAllTimers();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('init', () => {
  it('布局加载期间关闭 ready，防止导航提前消费聊天标签', async () => {
    const { layout } = installLayoutApi(() => null);
    let finish!: (layout: WorkbenchLayout | null) => void;
    const pending = new Promise<WorkbenchLayout | null>((resolve) => {
      finish = resolve;
    });
    layout.mockReturnValue(pending);
    const loading = state().init(project(uuid));
    expect(state().ready).toBe(false);
    finish(null);
    await loading;
    expect(state().ready).toBe(true);
    expect(state().owner).toEqual(project(uuid));
  });

  it('按项目恢复有内容的标签，合并旧空组并修复焦点', async () => {
    const saved: WorkbenchLayout = {
      root: {
        type: 'split',
        orientation: 'horizontal',
        ratio: 0.6,
        children: [
          { type: 'group', id: 'primary', tabs: ['document:a'], active: 'document:a' },
          { type: 'group', id: 'secondary', tabs: [], active: null },
        ],
      },
      focus: 'secondary',
      maximized: null,
    };
    const seen: WorkbenchOwner[] = [];
    installLayoutApi((owner) => {
      seen.push(owner);
      return saved;
    });
    await state().init(project(uuid));
    expect(seen).toEqual([project(uuid)]);
    expect(state().root).toEqual({
      type: 'group',
      id: 'primary',
      tabs: ['document:a'],
      active: 'document:a',
    });
    expect(state().focus).toBe('primary');
    expect(state().ready).toBe(true);
  });

  it('损坏的保存数据回退到空布局', async () => {
    installLayoutApi(
      () =>
        ({ root: groupOf('broken'), focus: 'nope', maximized: 'x' }) as unknown as WorkbenchLayout,
    );
    await state().init(project(uuid));
    expect(groups()).toHaveLength(1);
    expect(findGroup(state().root, 'primary')).toEqual({
      type: 'group',
      id: 'primary',
      tabs: [],
      active: null,
    });
  });

  it('旧布局全为空组时收敛为一个空根组并清除最大化', async () => {
    installLayoutApi(() => ({
      root: {
        type: 'split',
        orientation: 'vertical',
        ratio: 0.5,
        children: [
          { type: 'group', id: 'primary', tabs: [], active: null },
          { type: 'group', id: 'secondary', tabs: [], active: null },
        ],
      },
      focus: 'secondary',
      maximized: 'secondary',
    }));
    await state().init(project(uuid));
    expect(groups()).toHaveLength(1);
    expect(groups()[0]!.tabs).toEqual([]);
    expect(state().focus).toBe('primary');
    expect(state().maximized).toBeNull();
  });
});

describe('relocatePaths', () => {
  it('移动 Mac 目录只更新所属标签与固定状态，保留同前缀兄弟文件', () => {
    installLayoutApi(() => null);
    useWorkbenchLayout.setState({
      root: {
        type: 'group',
        id: 'primary',
        tabs: ['document:/repo/a/note.md', 'document:/repo/a\\sibling.md'],
        active: 'document:/repo/a/note.md',
        pinned: ['document:/repo/a\\sibling.md'],
      },
    });
    state().relocatePaths('/repo/a', '/repo/b');
    expect(groups()[0]).toEqual({
      type: 'group',
      id: 'primary',
      tabs: ['document:/repo/b/note.md', 'document:/repo/a\\sibling.md'],
      active: 'document:/repo/b/note.md',
      pinned: ['document:/repo/a\\sibling.md'],
    });
  });
});

describe('closeTab / closeTabs', () => {
  beforeEach(() => installLayoutApi(() => null));

  it('Terminal 的最后一处标签关闭才结束项目终端，切换/分屏不结束', () => {
    const closeProject = vi.fn(async (_projectId: string) => {});
    bridge.invoke.mockImplementation(async (channel: string, input: string) => {
      if (channel === 'terminal:closeProject') await closeProject(input);
    });
    const tab = `terminal:${uuid}` as const;
    state().openTab(tab);
    state().splitGroup('primary', 'vertical');
    const side = groups()[1]!;
    state().closeTab(tab, 'primary');
    expect(closeProject).not.toHaveBeenCalled();
    state().closeTab(tab, side.id);
    expect(closeProject).toHaveBeenCalledExactlyOnceWith(uuid);
  });
});

describe('moveTab / moveTabToEdge', () => {
  beforeEach(() => installLayoutApi(() => null));

  it('跨组移动去重：目标组已有同 id 标签时合并为一个', () => {
    state().openTab('document:a');
    state().openTab('document:b');
    state().splitGroup('primary', 'vertical');
    const side = groups()[1]!;
    state().moveTab('document:b', 'primary', side.id, 0);
    expect(side.tabs).toEqual(['document:b']);
    expect(findGroup(state().root, 'primary')?.tabs).toEqual(['document:a']);
    expect(state().focus).toBe(side.id);
    expect(side.active).toBe('document:b');
  });

  it('边缘拖放在目标侧创建新组并移入（左缘 → 新组在前）', () => {
    state().openTab('document:a');
    state().openTab('document:b');
    state().moveTabToEdge('document:a', 'primary', 'primary', 'left');
    const root = state().root;
    expect(root.type).toBe('split');
    if (root.type !== 'split') return;
    expect(root.orientation).toBe('vertical');
    expect(root.children[0]).toMatchObject({ type: 'group', tabs: ['document:a'] });
    expect(root.children[1]).toMatchObject({ type: 'group', id: 'primary', tabs: ['document:b'] });
    expect(walkGroups(root).flatMap((g) => g.tabs)).toEqual(['document:a', 'document:b']);
  });

  it('移走最后一个标签时移除来源组，保留目标的内容与焦点', () => {
    state().openTab('document:a');
    state().splitGroup('primary', 'vertical');
    const side = groups()[1]!;
    state().moveTab('document:a', 'primary', side.id, 0);
    expect(groups()).toHaveLength(1);
    expect(state().root).toMatchObject({ id: side.id, tabs: ['document:a'] });
    expect(state().focus).toBe(side.id);
  });
});

describe('splitGroup / setMaximized / setRatio', () => {
  beforeEach(() => installLayoutApi(() => null));

  it('split 包裹目标组、复制活动标签、焦点落到新组', () => {
    state().openTab('document:a');
    state().splitGroup('primary', 'vertical');
    const root = state().root;
    expect(root.type).toBe('split');
    expect(splitDepth(root)).toBe(1);
    const side = groups()[1]!;
    expect(side.tabs).toEqual(['document:a']);
    expect(state().focus).toBe(side.id);
  });
});

describe('持久化', () => {
  it('变更防抖 800ms 合并为一次 layout:save（按当前项目键控）', async () => {
    const { save } = installLayoutApi(() => null);
    await state().init(project(uuid));
    state().openTab('document:z');
    state().openTab('document:w');
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      owner: project(uuid),
      layout: {
        root: {
          type: 'group',
          id: 'primary',
          tabs: ['document:z', 'document:w'],
          active: 'document:w',
        },
        focus: 'primary',
        maximized: null,
      },
    });
  });

  it('800ms 去抖窗口内从项目切到会话：init 冲刷在途保存并按旧归属键控', async () => {
    const other = '00000000-0000-4000-8000-000000000003';
    const { save } = installLayoutApi(() => null);
    await state().init(project(uuid));
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);
    state().openTab('document:z');
    await state().init(session(other));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(2, {
      owner: project(uuid),
      layout: {
        root: { type: 'group', id: 'primary', tabs: ['document:z'], active: 'document:z' },
        focus: 'primary',
        maximized: null,
      },
    });
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenNthCalledWith(3, {
      owner: session(other),
      layout: {
        root: { type: 'group', id: 'primary', tabs: [], active: null },
        focus: 'primary',
        maximized: null,
      },
    });
  });
});

describe('togglePin / 固定区', () => {
  beforeEach(() => installLayoutApi(() => null));

  it('批量关闭跳过固定标签，固定标签只能显式逐个关闭', () => {
    for (const tab of ['document:a', 'document:b', 'document:c'] as const) state().openTab(tab);
    state().togglePin('document:a', 'primary');

    state().closeTabs('primary', 'right', 'document:a');
    expect(findGroup(state().root, 'primary')?.tabs).toEqual(['document:a']);

    state().openTab('document:b');
    state().togglePin('document:b', 'primary');
    state().openTab('document:c');
    state().closeTabs('primary', 'others', 'document:c');
    expect(findGroup(state().root, 'primary')?.tabs).toEqual([
      'document:a',
      'document:b',
      'document:c',
    ]);
    state().closeTabs('primary', 'all');
    expect(findGroup(state().root, 'primary')?.tabs).toEqual(['document:a', 'document:b']);
  });

  it('跨组移动保留固定状态（仿 VS Code），源组固定记录同步清理', () => {
    state().openTab('document:a');
    state().openTab('document:b');
    state().togglePin('document:a', 'primary');
    state().splitGroup('primary', 'vertical', true);
    const side = groups()[1]!;
    state().moveTab('document:a', 'primary', side.id);
    expect(findGroup(state().root, 'primary')?.tabs).toEqual(['document:b']);
    expect(findGroup(state().root, 'primary')?.pinned).toBeUndefined();
    expect(findGroup(state().root, side.id)?.tabs).toEqual(['document:a']);
    expect(findGroup(state().root, side.id)?.pinned).toEqual(['document:a']);
  });
});

function groupOf(id: string) {
  return { type: 'group', id, tabs: [], active: null };
}
