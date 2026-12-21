// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectQueryEvents } from '../../../../src/app/renderer/shell/query-events';
import { chatContract } from '../../../../src/modules/chat/contract';
import { useChatDrafts, useSessions } from '../../../../src/modules/chat/view';
import { reviewContract } from '../../../../src/modules/review/contract';
import { t } from '../../../../src/core/protocol/i18n';
import type { WorkspaceChat } from '../../../../src/core/protocol/agent';
import type { GroupNode } from '../../../../src/core/protocol/workbench';
import type { WorkspaceEntry, WorkspaceState } from '../../../../src/modules/workspace/contract';

const { api, desktop, events } = vi.hoisted(() => {
  const handlers: Record<string, (input: never) => unknown> = {};
  const events = new Map<string, (payload: unknown) => void>();
  const desktop = {
    bridge: {
      invoke: async (channel: string, input: never) =>
        channel.startsWith('remotes:') ? [] : handlers[channel.split(':')[1]!]?.(input),
      subscribe(channel: string, listener: (payload: unknown) => void) {
        events.set(channel, listener);
        return () => events.delete(channel);
      },
    },
  } as unknown as NonNullable<typeof window.nisyro>;
  window.nisyro = desktop;
  return { api: handlers, desktop, events };
});
import { useTreeState } from '../../../../src/app/renderer/navigation/store';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';
import { useWorkspaceStore } from '../../../../src/modules/workspace/view';
import { createDefaultLayout } from '../../../../src/app/renderer/workbench/layout-schema';
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';

const mediaStub = () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let WorkbenchExplorer: typeof import('../../../../src/app/renderer/workbench/WorkbenchExplorer').WorkbenchExplorer;
let currentContainerOf: typeof import('../../../../src/app/renderer/workbench/WorkbenchExplorer').currentContainerOf;
let WorkbenchShell: typeof import('../../../../src/app/renderer/workbench/WorkbenchShell').WorkbenchShell;

beforeAll(async () => {
  vi.stubGlobal('matchMedia', mediaStub);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  ({ WorkbenchExplorer, currentContainerOf } =
    await import('../../../../src/app/renderer/workbench/WorkbenchExplorer'));
  ({ WorkbenchShell } = await import('../../../../src/app/renderer/workbench/WorkbenchShell'));
});

const remoteProject: WorkspaceEntry = {
  id: 'p-remote',
  parentId: null,
  name: '远端项目',
  kind: 'project',
  path: '/home/u/proj',
  remoteId: 'r-1',
  updatedAt: '2026-10-09T00:00:00.000Z',
};

const localProject: WorkspaceEntry = {
  id: '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4d',
  parentId: null,
  name: '本地项目',
  kind: 'project',
  path: 'D:/nisyro/workspace/本地项目',
  remoteId: null,
  updatedAt: '2026-10-09T00:00:00.000Z',
};

const localFolder: WorkspaceEntry = {
  id: 'f-local',
  parentId: localProject.id,
  name: '资料',
  kind: 'folder',
  path: 'D:/nisyro/workspace/本地项目/资料',
  remoteId: null,
  updatedAt: '2026-10-09T00:00:00.000Z',
};

const workspace: WorkspaceState = {
  entries: [remoteProject, localProject],
  directory: 'D:/nisyro',
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', mediaStub);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.scrollIntoView = () => {};
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient();
  connectQueryEvents(queryClient, [chatContract, reviewContract], desktop.bridge);
  delete window.nisyro;
  for (const name of Object.keys(api)) delete api[name];
  api.sessionTitle = () => '新对话';
  useWorkspaceStore.setState({
    workspace,
    overview: null,
    directories: {},
    loaded: true,
    error: null,
  });
  useNavigationStore.setState({ view: 'chat', projectId: null, sessionId: null });
  useSessions.setState({ lists: {} });
  useWorkbenchLayout.setState({ ...createDefaultLayout(), owner: null, ready: false });
  useTreeState.setState({
    expanded: [],
    query: '',
    selected: null,
    pendingCreate: null,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  events.clear();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

const newButton = () => document.querySelector<HTMLElement>('[aria-label="新建"]');
const collapseButton = () => document.querySelector('[aria-label="全部收起"]');
const blank = () =>
  [...document.querySelectorAll<HTMLElement>('#workspace-explorer section')].find(
    (section) => section.querySelector('h3')?.textContent === '文件',
  )!;

const nameInput = () => document.querySelector<HTMLInputElement>('[aria-label="新文件名称"]');

async function render(
  projectId: string | null,
  activeDocKey: string | null = null,
  sessionId: string | null = projectId ? null : crypto.randomUUID(),
) {
  const onAction = vi.fn();
  const onCreated = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchExplorer
          activeDocKey={activeDocKey}
          activeTab={null}
          onAction={onAction}
          onCreated={onCreated}
          onOpenDocument={(key) => void useNavigationStore.getState().openDocument(key)}
          onOpenToSide={() => {}}
          projectId={projectId}
          sessionId={sessionId}
        />
      </QueryClientProvider>,
    ),
  );
  return { onAction, onCreated };
}

it.each([
  [localProject, 'explorer'],
  [remoteProject, 'vscode'],
] as const)(
  'opens $0.name only after selecting $1 from the project menu',
  async (project, target) => {
    window.nisyro = desktop;
    const open = vi.fn();
    api.openProjectDirectory = open;
    await render(project.id);
    const trigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('shell.open_project')}"]`,
    )!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(open).not.toHaveBeenCalled();
    const options = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(options).toHaveLength(project.remoteId ? 1 : 2);
    await act(async () => options[0]!.click());
    expect(open).toHaveBeenCalledExactlyOnceWith({ id: project.id, target });
  },
);

it('opens the current project terminal from the file sidebar', async () => {
  window.nisyro = desktop;
  useWorkbenchLayout.setState({ owner: { kind: 'project', id: localProject.id }, ready: true });
  await render(localProject.id);
  const terminal = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${t('shell.open_project_terminal')}"]`,
  )!;
  await act(async () => terminal.click());
  expect(useWorkbenchLayout.getState().root).toMatchObject({
    active: `terminal:${localProject.id}`,
  });
});

it('hides the write entries while a remote project is open', async () => {
  const { onAction } = await render(remoteProject.id);
  expect(newButton()).toBeNull();
  expect(collapseButton()).toBeTruthy();

  await act(async () => blank().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(onAction).not.toHaveBeenCalled();
  expect(nameInput()).toBeNull();
});

it('opens a project session when entering an empty layout and after closing its last tab', async () => {
  window.nisyro = desktop;
  api.layout = () => null;
  api.listSessions = () => [];
  let sessionNumber = 0;
  const create = vi.fn(({ projectId }: { projectId: string }): WorkspaceChat => ({
    sessionId: `project-chat-${++sessionNumber}`,
    projectId,
    cwd: localProject.path ?? null,
    configured: false,
    providerId: null,
    providerName: null,
    model: '',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: [],
  }));
  api['create-session'] = create;
  useNavigationStore.getState().openProject(localProject.id);

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchShell />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() =>
    expect(useWorkbenchLayout.getState().root).toMatchObject({
      active: 'chat:project-chat-1',
    }),
  );

  await act(async () => useWorkbenchLayout.getState().closeTab('chat:project-chat-1'));
  await vi.waitFor(() =>
    expect(useWorkbenchLayout.getState().root).toMatchObject({
      active: 'chat:project-chat-2',
    }),
  );
  expect(create.mock.calls).toEqual([
    [{ projectId: localProject.id }],
    [{ projectId: localProject.id }],
  ]);
});

const treeRow = (label: string) =>
  [...document.querySelectorAll('[role="treeitem"]')].find(
    (el) => el.getAttribute('aria-label') === label,
  );

it('shows only the session share in a chat, never workspace projects', async () => {
  useWorkspaceStore.setState({
    workspace: { ...workspace, entries: [...workspace.entries, localFolder] },
  });
  useTreeState.setState({ expanded: [localProject.id] });
  await render(null, 'active-document');
  expect(treeRow('资料')).toBeUndefined();
  expect(treeRow('本地项目')).toBeUndefined();
});

it.each(['project', 'chat'])(
  'imports dropped files into the current %s directory',
  async (scope) => {
    const sessionId = crypto.randomUUID();
    const parentId =
      scope === 'project' ? localProject.id : `${workspace.directory}/chat-share/${sessionId}`;
    const path = 'D:/Downloads/report.md';
    const file = new File(['report'], 'report.md');
    const imported = vi.fn(() => []);
    api.importDroppedFiles = imported;
    api.state = () => workspace;
    window.nisyro = { ...desktop, pathForFile: () => path };
    await render(
      scope === 'project' ? localProject.id : null,
      null,
      scope === 'chat' ? sessionId : null,
    );
    const surfaces = ['h3', '[aria-label="新建文件"]', '[role="tree"]'];
    for (const [index, selector] of surfaces.entries()) {
      const target = blank().querySelector(selector)!;
      const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
      await act(async () => {
        for (const type of ['dragover', 'drop']) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
          target.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
        }
      });
      await vi.waitFor(() => expect(imported).toHaveBeenCalledTimes(index + 1));
      expect(imported).toHaveBeenLastCalledWith({ parentId, paths: [path] });
    }
  },
);

it.each(['picker', 'drop', 'empty'])('adds %s uploads to the chat', async (source) => {
  const sessionId = crypto.randomUUID();
  const folder = `${workspace.directory}/chat-sessions/${sessionId}/uploads`;
  const path = `${folder}/原稿.md`;
  const oldPath = `${folder}/已有附件.md`;
  const title = '本周报告';
  const at = '2026-11-29T01:03:00Z';
  useSessions.setState({
    lists: {
      general: [
        { id: sessionId, title, projectId: null, pinned: false, createdAt: at, updatedAt: at },
      ],
    },
  });
  useNavigationStore.setState({ sessionId, sessionExplorers: { [sessionId]: {} } });
  useWorkbenchLayout.setState({
    ...createDefaultLayout(),
    owner: { kind: 'session', id: sessionId },
    ready: true,
  });
  const upload = vi.fn(() => [path]);
  api.uploadAttachments = upload;
  const remove = vi.fn();
  api.removeUpload = remove;
  const download = vi.fn();
  api.downloadFile = download;
  const staged = {
    id: crypto.randomUUID(),
    kind: 'attachment',
    name: '原稿.md',
    size: 5,
    previewUrl: null,
  };
  const oldAttachment = { ...staged, id: crypto.randomUUID(), name: '已有附件.md' };
  const stage = vi.fn((input: { path: string }) => (input.path === path ? staged : oldAttachment));
  api.stageUpload = stage;
  api.localReferenceFiles = vi.fn(() => [
    ...(source === 'empty'
      ? []
      : [
          {
            id: oldPath,
            parentId: folder,
            path: oldPath,
            name: '已有附件.md',
            kind: 'file',
            updatedAt: at,
          },
        ]),
    ...(upload.mock.calls.length && !remove.mock.calls.length
      ? [{ id: path, parentId: folder, path, name: '原稿.md', kind: 'file', updatedAt: at }]
      : []),
  ]);
  const sourcePath = 'D:/Downloads/原稿.md';
  const file = new File(['draft'], '原稿.md');
  const pathForFile = vi.fn(() => sourcePath);
  window.nisyro = { ...desktop, pathForFile };
  await render(null, null, sessionId);

  const explorerToggle = container.querySelector('[aria-controls="workspace-explorer"]');
  expect(explorerToggle?.getAttribute('aria-expanded')).toBe('false');
  await act(async () =>
    useNavigationStore.getState().setSessionExplorerCollapsed(sessionId, false),
  );
  expect(explorerToggle?.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('button[title="本周报告"]')).toBeTruthy();
  expect([...container.querySelectorAll('h3')].slice(0, 2).map((h) => h.textContent)).toEqual([
    '附件',
    '文件',
  ]);
  await vi.waitFor(() => {
    expect(container.querySelector('button[aria-label="上传附件"]')).toBeTruthy();
  });
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="上传附件"]')!;
  if (source !== 'drop') {
    await act(async () => button.click());
    expect(upload).toHaveBeenCalledWith({ sessionId, paths: undefined });
  } else {
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    const send = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      button.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    await act(async () => {
      send('dragover');
      expect(dataTransfer.dropEffect).toBe('copy');
      send('drop');
    });
    expect(pathForFile).toHaveBeenCalledWith(file);
    expect(upload).toHaveBeenCalledWith({ sessionId, paths: [sourcePath] });
  }
  await vi.waitFor(() => {
    expect(api.localReferenceFiles).toHaveBeenLastCalledWith(folder);
    expect(treeRow('原稿.md')).toBeTruthy();
    expect(stage).toHaveBeenCalledExactlyOnceWith({ sessionId, path });
    expect(useChatDrafts.getState().attachments[sessionId]).toEqual([staged]);
    expect(useWorkbenchLayout.getState().root).toMatchObject({ active: `chat:${sessionId}` });
  });
  const chooseAction = async (label: string, name: string) => {
    const menu = container.querySelector<HTMLButtonElement>(`button[aria-label="${name} 的操作"]`)!;
    await act(async () => {
      menu.focus();
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const actions = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await act(async () => actions.find((action) => action.textContent === label)!.click());
  };
  await chooseAction('下载', '原稿.md');
  expect(download).toHaveBeenCalledWith(path);
  await act(async () => (treeRow('原稿.md') as HTMLElement).click());
  expect(useWorkbenchLayout.getState().root).toMatchObject({ active: `document:${path}` });
  await chooseAction('移动到回收站', '原稿.md');
  expect(remove).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="alertdialog"]')!;
  const confirm = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent === '移动到回收站',
  )!;
  await act(async () => confirm.click());
  await vi.waitFor(() => {
    expect(remove).toHaveBeenCalledExactlyOnceWith({ sessionId, path });
    expect(treeRow('原稿.md')).toBeFalsy();
    expect(useChatDrafts.getState().attachments[sessionId]).toBeUndefined();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
  if (source === 'empty') {
    useChatDrafts.getState().setAttachments(sessionId, []);
    return;
  }
  await chooseAction('添加到对话', '已有附件.md');
  await vi.waitFor(() => {
    expect(stage).toHaveBeenLastCalledWith({ sessionId, path: oldPath });
    expect(useChatDrafts.getState().attachments[sessionId]).toEqual([oldAttachment]);
    expect(useWorkbenchLayout.getState().root).toMatchObject({ active: `chat:${sessionId}` });
  });
  useChatDrafts.getState().setAttachments(sessionId, []);
});

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
const key = (input: HTMLInputElement, name: string) =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));

it.each(['empty action', 'double-click'])(
  'creates files inline from %s and submits with Enter',
  async (source) => {
    const created: WorkspaceEntry = {
      ...localProject,
      id: 'D:/nisyro/workspace/本地项目/a/b.md',
      name: 'b.md',
      kind: 'file',
    };
    const create = vi.fn(async () => created);
    api.create = create;
    api.state = async () => workspace;
    window.nisyro = desktop;
    const { onAction, onCreated } = await render(localProject.id);
    const createButton = container.querySelector<HTMLButtonElement>('[aria-label="新建文件"]')!;
    expect(createButton).toBeTruthy();
    await act(async () => {
      if (source === 'empty action') createButton.click();
      else blank().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(onAction).not.toHaveBeenCalled();
    const input = nameInput()!;
    expect(document.activeElement).toBe(input);
    await act(async () => type(input, 'a/b.md'));
    await act(async () => key(input, 'Enter'));
    expect(create).toHaveBeenCalledWith({
      name: 'a/b.md',
      parentId: localProject.id,
      kind: 'file',
    });
    expect(onCreated).toHaveBeenCalledWith(created);
    expect(nameInput()).toBeNull();
  },
);

it('falls back to the current project root when the selection belongs to another project', () => {
  useWorkspaceStore.setState({
    workspace: { ...workspace, entries: [...workspace.entries, localFolder] },
    loaded: true,
    error: null,
  });
  expect(currentContainerOf(localFolder.id, remoteProject.id)).toBe(remoteProject.id);
  expect(currentContainerOf(localFolder.id, localProject.id)).toBe(localFolder.id);
  expect(currentContainerOf(null, localProject.id)).toBe(localProject.id);
  expect(currentContainerOf(localProject.id, null)).toBe(localProject.id);
});

it('switches the project sidebar and reuses the diff tab for the same file', async () => {
  const { useWorkbenchLayout } =
    await import('../../../../src/app/renderer/workbench/layout-store');
  const { walkGroups } = await import('../../../../src/app/renderer/workbench/layout-schema');
  window.nisyro = desktop;
  const read = vi.fn(async () => ({
    available: true,
    warnings: [],
    files: [{ path: 'src/app.ts', status: 'modified' }],
  }));
  api.readUncommittedChanges = read;
  api.projectBranch = () => 'main';
  api.projectGraph = () => ({
    commits: [],
    hasMore: false,
    head: null,
    branch: 'main',
    defaultBranch: 'main',
    remoteNames: [],
    upstream: null,
  });
  await render(localProject.id);
  const toggle = (name: string) =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="项目侧栏内容"] button'),
    ).find((button) => button.getAttribute('aria-label') === name)!;

  expect(read).not.toHaveBeenCalled();
  await act(async () => toggle('改动').click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(read).toHaveBeenCalledExactlyOnceWith(localProject.id);
  const fileFilter = () => container.querySelector('[aria-label="筛选已同步内容"]')!;
  expect(fileFilter().closest('[hidden]')).not.toBeNull();

  const file = container.querySelector<HTMLButtonElement>('button[title="src/app.ts"]')!;
  await act(async () => {
    file.click();
    file.click();
  });
  expect(walkGroups(useWorkbenchLayout.getState().root).flatMap((group) => group.tabs)).toEqual([
    `review:${localProject.id}:uncommitted:src/app.ts`,
  ]);

  await act(async () => toggle('文件').click());
  expect(fileFilter().closest('[hidden]')).toBeNull();
  expect(container.querySelector('[aria-label="筛选改动"]')).toBeNull();
});

it('restores a searchable deleted file from a saved timeline version without a selected file', async () => {
  const sessionId = crypto.randomUUID();
  const path = 'share/notes/lost.txt';
  const file = `D:/nisyro/chat-share/${sessionId}/notes/lost.txt`;
  const otherFile = `D:/nisyro/chat-share/${crypto.randomUUID()}/notes/lost.txt`;
  const savedId = 'a'.repeat(40);
  const deletedId = 'b'.repeat(40);
  const at = '2026-11-29T01:03:00Z';
  api.fileTimelineFiles = () => [
    { path, file: otherFile, title: '另一个聊天', deleted: false },
    { path, file, title: '记录所在聊天', deleted: true },
  ];
  const loadTimeline = vi.fn(() => ({
    sessionId,
    path,
    entries: [
      {
        fromEventId: deletedId,
        toEventId: deletedId,
        at,
        source: { kind: 'user' },
        status: 'deleted',
        exists: false,
        restorable: true,
      },
      {
        fromEventId: savedId,
        toEventId: savedId,
        at,
        source: { kind: 'user' },
        status: 'added',
        exists: true,
        restorable: true,
        name: '初稿',
      },
    ],
  }));
  api.fileTimeline = loadTimeline;
  api.restoreFileVersion = vi.fn();
  window.nisyro = desktop;

  const search = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  await render(null, null, sessionId);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('section[aria-label="时间线"] h2 button')!.click(),
  );
  const more = container.querySelector<HTMLButtonElement>('[aria-label="时间线更多操作"]')!;
  await act(async () => {
    more.focus();
    more.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
  });
  await vi.waitFor(() => expect(document.querySelector('[role="menuitem"]')).toBeTruthy());
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click());
  await vi.waitFor(() => expect(options()).toHaveLength(2));
  expect(loadTimeline).not.toHaveBeenCalled();
  await act(async () => type(search(), 'notes lost 记录所在聊天'));
  expect(options()).toHaveLength(1);
  expect(options()[0]!.textContent).toContain('已删除');
  await act(async () => key(search(), 'Enter'));
  await vi.waitFor(() => expect(options()).toHaveLength(2));
  expect(loadTimeline).toHaveBeenCalledWith({ path: file });
  expect(options()[0]!.getAttribute('aria-disabled')).toBe('true');
  await act(async () => type(search(), '初稿'));
  expect(options()).toHaveLength(1);
  await act(async () => key(search(), 'Enter'));
  expect(api.restoreFileVersion).not.toHaveBeenCalled();
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
      .find((button) => button.textContent === '取消')!
      .click(),
  );
  expect(search().value).toBe('初稿');
  expect(api.restoreFileVersion).not.toHaveBeenCalled();
  await act(async () => key(search(), 'Enter'));
  const confirm = document.querySelector('[role="alertdialog"]')!;
  await act(async () =>
    [...confirm.querySelectorAll('button')]
      .find((button) => button.textContent === '还原')!
      .click(),
  );
  await vi.waitFor(() => {
    expect(api.restoreFileVersion).toHaveBeenCalledWith({ sessionId, path, eventId: savedId });
    expect(document.querySelector('input[role="combobox"]')).toBeNull();
  });
});

it('grows the timeline when its top divider is dragged up and clamps the available space', async () => {
  const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480);
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get');
  offsetHeight.mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'SECTION' ? 149 : 112;
  });

  try {
    await render(null);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('section[aria-label="时间线"] h2 button')!.click(),
    );
    const divider = container.querySelector<HTMLElement>('[aria-label="调整时间线高度"]')!;
    divider.setPointerCapture = vi.fn();
    divider.hasPointerCapture = () => false;
    const drag = (type: string, clientY: number) =>
      divider.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          isPrimary: true,
          clientY,
        }),
      );
    const body = document.getElementById(
      container
        .querySelector<HTMLButtonElement>('section[aria-label="时间线"] h2 button')!
        .getAttribute('aria-controls')!,
    )!;
    await act(async () => {
      drag('pointerdown', 350);
      drag('pointermove', 280);
    });
    const increased = Number.parseFloat(body.style.height);
    expect(increased).toBeGreaterThan(112);
    await act(async () => drag('pointermove', -350));
    const maximum = Number.parseFloat(body.style.height);
    expect(maximum).toBeGreaterThan(increased);
    expect(maximum).toBeLessThan(480);
    await act(async () => {
      drag('pointermove', -450);
      drag('pointerup', -450);
    });
    expect(Number.parseFloat(body.style.height)).toBe(maximum);
  } finally {
    clientHeight.mockRestore();
    offsetHeight.mockRestore();
  }
});

it('keeps loading the pinned timeline when another file is selected and opens its Git version', async () => {
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  focusManager.setFocused(true);
  const sessionId = crypto.randomUUID();
  const folder = `D:/nisyro/chat-share/${sessionId}`;
  const files = ['first.txt', 'second.txt'].map((name) => ({
    ...localFolder,
    id: `${folder}/${name}`,
    path: `${folder}/${name}`,
    parentId: folder,
    name,
    kind: 'file' as const,
  }));
  const [first, second] = files;
  const eventId = 'a'.repeat(40);
  const initialEntry = {
    fromEventId: eventId,
    toEventId: eventId,
    at: new Date().toISOString(),
    status: 'modified',
    source: { kind: 'user' },
    exists: true,
    restorable: true,
  };
  const savedEntries = [initialEntry];
  const loadTimeline = vi.fn(({ path }: { path: string }) => ({
    sessionId,
    path: `share/${path.slice(folder.length + 1)}`,
    entries: [...savedEntries],
  }));
  api.fileTimeline = loadTimeline;
  window.nisyro = desktop;
  useWorkspaceStore.setState({ workspace: { ...workspace, entries: files } });
  const group: GroupNode = {
    type: 'group',
    id: 'primary',
    tabs: [`chat:${sessionId}`],
    active: `chat:${sessionId}`,
  };
  useWorkbenchLayout.setState({ root: group, ready: true });

  const waitForRead = (path: string | null) =>
    act(async () => {
      await vi.waitFor(() => expect(loadTimeline).toHaveBeenLastCalledWith({ path }));
      await vi.advanceTimersByTimeAsync(1);
    });
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  await render(null, first!.id, sessionId);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-controls][aria-expanded="false"]:has(span[title])',
      )!
      .click(),
  );
  await waitForRead(first!.path);
  await act(async () => button('固定时间线').click());
  await render(null, second!.id, sessionId);
  loadTimeline.mockClear();
  await act(async () => button('刷新时间线').click());
  await waitForRead(first!.path);

  const version = `review:${sessionId}:version:${eventId}:${eventId}:share/${first!.name}`;
  const { parseReviewTabId } = await import('../../../../src/modules/review/view/tab/tab-id');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('ul[aria-label="文件时间线"] button')!.click(),
  );
  expect(useWorkbenchLayout.getState().root).toMatchObject({ active: version });
  expect(parseReviewTabId(version)).toMatchObject({ kind: 'version', toEventId: eventId });

  await act(async () => button('取消固定时间线').click());
  await waitForRead(second!.path);

  const timestamps = () => [...container.querySelectorAll('time')].map((time) => time.textContent);
  const initialTimestamps = timestamps();
  expect(initialTimestamps).toHaveLength(1);
  loadTimeline.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(9_000));
  expect(loadTimeline).not.toHaveBeenCalled();
  expect(timestamps()).toEqual(initialTimestamps);
  await act(async () => vi.advanceTimersByTimeAsync(1001));
  expect(loadTimeline).toHaveBeenLastCalledWith({ path: second!.path });
  expect(timestamps()).not.toEqual(initialTimestamps);

  loadTimeline.mockClear();
  const newEventId = 'b'.repeat(40);
  savedEntries.unshift({
    ...initialEntry,
    fromEventId: newEventId,
    toEventId: newEventId,
    at: new Date().toISOString(),
  });
  await act(async () => {
    events.get('review:fileTimeline')!(undefined);
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(loadTimeline).toHaveBeenLastCalledWith({ path: second!.path });
  expect(timestamps()).toHaveLength(2);

  const openMenu = async (index: number) => {
    const row = container.querySelectorAll<HTMLButtonElement>('ul[aria-label="文件时间线"] button')[
      index
    ]!;
    await act(async () => {
      row.focus();
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(20));
  };
  const choose = (name: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === name)!
        .click(),
    );
  const activeReview = () =>
    parseReviewTabId((useWorkbenchLayout.getState().root as GroupNode).active!);
  await openMenu(1);
  await choose('选择以进行比较');
  await openMenu(0);
  await choose('与已选项目进行比较');
  expect(activeReview()).toMatchObject({
    kind: 'comparison',
    fromEventId: eventId,
    toEventId: newEventId,
  });

  await openMenu(0);
  await choose('显示内容');
  expect(activeReview()).toMatchObject({ kind: 'snapshot', eventId: newEventId });

  await openMenu(0);
  await choose('与文件进行比较');
  expect(activeReview()).toMatchObject({
    kind: 'comparison',
    fromEventId: newEventId,
    toEventId: null,
  });
});
