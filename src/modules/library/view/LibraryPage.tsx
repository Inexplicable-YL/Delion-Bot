import { useState, type ComponentType, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowsUpDownIcon,
  ChevronDownIcon,
  FunnelIcon,
  ListBulletIcon,
  PlusIcon,
  RectangleStackIcon,
  Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import { CHAT_TOKEN_CHARACTER } from '../../../core/protocol/chat-input';
import { agentClient, removeChatUpload, useChatDrafts, useSessions } from '../../chat/view';
import { useSites } from '../../deploy/view';
import { siteTitle, type DeployedSite } from '../../deploy/contract';
import { documentClient } from '../../document/view';
import type { OfficeDocumentFormat } from '../../document/contract';
import { CreateFileMenu } from './CreateFileMenu';
import {
  storageJoin,
  updateEntry,
  useWorkspaceHost,
  useWorkspaceStore,
  workspaceClient,
} from '../../workspace/view';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { ConfirmDialog } from '../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { IconButton } from '../../../ui/IconButton';
import { Resizer, useResizerWidth } from '../../../ui/Resizer';
import { SearchInput } from '../../../ui/SearchInput';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { SidebarIcon } from '../../../ui/SidebarIcon';
import { Skeleton } from '../../../ui/Skeleton';
import { showToast } from '../../../ui/Toast';
import { useMediaQuery } from '../../../ui/use-media-query';
import { withViewTransition } from '../../../ui/view-transition';
import { useNow } from '../../../ui/use-now';
import { cn } from '../../../ui/cn';
import { overlayFade } from '../../../ui/motion';
import type { LibraryItem } from '../contract';
import { libraryClient, refreshLibrary, useLibraryItems } from './client';
import { LibraryGrid, LibraryList } from './LibraryItems';
import type { LibraryItemActions } from './LibraryItemMenu';
import {
  filterLibrary,
  librarySortLabels,
  librarySorts,
  librarySourceLabels,
  libraryTabLabels,
  libraryTabs,
  noteFileName,
  type LibrarySort,
  type LibrarySourceFilter,
  type LibraryTab,
} from './library-filter';
import { LibrarySidebar } from './LibrarySidebar';
import { LibraryFileMenu } from './LibraryFileMenu';
import { NameDialog, type NameRequest } from './NameDialog';
import { useLibraryPreferences, type LibraryLayout } from './preferences';

export interface LibraryFileProps {
  title?: ReactNode;
  path: string;
  sessionId: string;
  onOpen: (path: string, sessionId: string) => void;
  onClose: () => void;
}

export interface LibraryHost {
  File: ComponentType<LibraryFileProps>;
  openSite: (siteId: string) => void;
  openChat: (sessionId: string) => void;
}

const layouts = ['list', 'grid'] as const satisfies readonly LibraryLayout[];
const NARROW_WINDOW_QUERY = '(width < 64rem)';
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 360;

const createRequest: NameRequest = {
  title: '新建笔记',
  description: '笔记会放进一个新的随聊，可以边写边让 Agent 帮忙。',
  confirmLabel: '创建笔记',
  initialName: '新笔记.md',
};

async function createNote(input: string) {
  const name = noteFileName(input);
  const chat = await agentClient['create-session']({ projectId: null });
  if (!chat.sessionId) throw new Error('会话创建失败');
  useSessions.getState().putChat(chat.sessionId, chat);
  await useWorkspaceStore.getState().load();
  const { directory } = useWorkspaceStore.getState().workspace;
  const title = name.replace(/^.*[\\/]/, '').replace(/\.(?:md|markdown)$/i, '');
  const entry = await workspaceClient.create({
    parentId: storageJoin(directory, 'chat-share', chat.sessionId),
    name,
    kind: 'file',
    text: `# ${title}\n`,
  });
  return { path: entry.path ?? entry.id, sessionId: chat.sessionId };
}

function LoadingList() {
  return (
    <div aria-busy="true" className="grid gap-2" role="status">
      <span className="sr-only">正在读取资料…</span>
      {[0, 1, 2, 3].map((row) => (
        <Skeleton className="h-row-comfy rounded-card" key={row} />
      ))}
    </div>
  );
}

function FilterMenu<T extends string>({
  label,
  icon: Icon,
  value,
  options,
  labels,
  onChange,
}: {
  label: string;
  icon: typeof FunnelIcon;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={`${label}：${labels[value]}`} size="sm" variant="ghost">
          <Icon />
          {labels[value]}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup onValueChange={(next) => onChange(next as T)} value={value}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {labels[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function matches(site: DeployedSite, query: string) {
  const term = query.trim().toLocaleLowerCase();
  return (
    !term ||
    [
      siteTitle(site),
      site.name,
      site.url,
      site.customDomain ?? '',
      ...site.pendingDomains.map((entry) => entry.domain),
    ].some((value) => value.toLocaleLowerCase().includes(term))
  );
}

const siteOrder: Record<LibrarySort, (a: DeployedSite, b: DeployedSite) => number> = {
  modified: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  name: (a, b) => siteTitle(a).localeCompare(siteTitle(b), 'zh-CN', { numeric: true }),
  size: (a, b) => b.lastState.totalBytes - a.lastState.totalBytes,
};

function LibrarySites({
  query,
  sort,
  layout,
  now,
  openSite,
}: {
  query: string;
  sort: LibrarySort;
  layout: LibraryLayout;
  now: number;
  openSite: LibraryHost['openSite'];
}) {
  const sites = useSites();
  if (sites.isError) return <ErrorText size="sm">{errorMessage(sites.error)}</ErrorText>;
  if (sites.isPending) return <LoadingList />;
  if (!sites.data.length)
    return <EmptyState title="还没有发布过网站" description="发布成功的网站会显示在这里。" />;
  const shown = sites.data.filter((site) => matches(site, query)).toSorted(siteOrder[sort]);
  if (!shown.length)
    return <EmptyState title="没有符合条件的网站" description="换个关键词试试。" />;
  const ItemsView = layout === 'grid' ? LibraryGrid : LibraryList;
  return <ItemsView sites={shown} now={now} openSite={openSite} />;
}

export function LibraryPage({ host }: { host: LibraryHost }) {
  const queryClient = useQueryClient();
  const workspaceHost = useWorkspaceHost();
  const now = useNow(60_000);
  const items = useLibraryItems();
  const { layout, sort, favorites, toggleFavorite, sidebarCollapsed, sidebarWidth } =
    useLibraryPreferences();
  const resize = useResizerWidth(sidebarWidth, (width) =>
    useLibraryPreferences.setState({ sidebarWidth: width }),
  );
  const narrow = useMediaQuery(NARROW_WINDOW_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarVisible = narrow ? drawerOpen : !sidebarCollapsed;
  const paneBackground = cn(
    sidebarVisible && !narrow ? 'bg-surface' : 'bg-page',
    'in-data-wallpaper:bg-transparent',
  );
  const [scrolled, setScrolled] = useState(false);
  const [tab, setTab] = useState<LibraryTab>('all');
  const [source, setSource] = useState<LibrarySourceFilter>('all');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ item: LibraryItem; request: NameRequest } | null>(
    null,
  );
  const [removing, setRemoving] = useState<LibraryItem | null>(null);
  const [opened, setOpened] = useState<{
    path: string;
    sessionId: string;
    newFile?: boolean;
  } | null>(null);
  const openFile = (path: string, sessionId: string) => setOpened({ path, sessionId });

  const create = useMutation({
    mutationFn: createNote,
    networkMode: 'always',
    onSuccess: ({ path, sessionId }) => {
      setCreating(false);
      void refreshLibrary(queryClient);
      setOpened({ path, sessionId, newFile: true });
    },
  });
  const office = useMutation({
    mutationFn: (format: OfficeDocumentFormat) => documentClient.createOffice({ format }),
    networkMode: 'always',
    onSuccess: ({ path, sessionId }, format) => {
      useChatDrafts.getState().update(sessionId, {
        prompt: `${CHAT_TOKEN_CHARACTER} `,
        tokens: [{ at: 0, token: { kind: 'skill', name: format, origin: 'builtin' } }],
      });
      void refreshLibrary(queryClient);
      setOpened({ path, sessionId, newFile: true });
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '创建文件失败', description: errorMessage(error) }),
  });
  const upload = useMutation({
    mutationFn: libraryClient.upload,
    networkMode: 'always',
    onSuccess: (result) => {
      const path = result?.paths[0];
      if (!result || !path) return;
      setDrawerOpen(false);
      void refreshLibrary(queryClient);
      openFile(path, result.sessionId);
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '上传文件失败', description: errorMessage(error) }),
  });
  const creatingFile = office.isPending || upload.isPending;
  const rename = useMutation({
    mutationFn: async ({ item, name }: { item: LibraryItem; name: string }) => {
      const result = await updateEntry(item.path, { name }, workspaceHost);
      if (favorites.includes(item.path) && result.toPath) {
        toggleFavorite(item.path);
        toggleFavorite(result.toPath);
      }
      return result.toPath;
    },
    networkMode: 'always',
    onSuccess: (path, { item }) => {
      if (path)
        setOpened((current) => (current?.path === item.path ? { ...current, path } : current));
      setRenaming(null);
      void refreshLibrary(queryClient);
    },
  });
  const remove = useMutation({
    mutationFn: (item: LibraryItem) =>
      item.source === 'upload'
        ? removeChatUpload({ sessionId: item.sessionId, path: item.path })
        : workspaceClient.remove(item.path),
    networkMode: 'always',
    onSuccess: (_, item) => {
      if (favorites.includes(item.path)) toggleFavorite(item.path);
      setRemoving(null);
      void refreshLibrary(queryClient);
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '移动到回收站失败', description: errorMessage(error) }),
  });

  const actions: LibraryItemActions = {
    open: (item) => openFile(item.path, item.sessionId),
    openChat: (item) => host.openChat(item.sessionId),
    toggleFavorite: (item) => toggleFavorite(item.path),
    rename: (item) => {
      rename.reset();
      setRenaming({
        item,
        request: {
          title: '重命名',
          description: '只改文件名，内容与所在对话保持不变。',
          confirmLabel: '重命名',
          initialName: item.name,
        },
      });
    },
    remove: setRemoving,
  };
  const all = items.data ?? [];
  const shown = filterLibrary(all, { tab, source, query, sort, favorites });
  const filtered = tab !== 'all' || source !== 'all' || query.trim() !== '';
  const ItemsView = layout === 'grid' ? LibraryGrid : LibraryList;
  const startCreate = () => {
    create.reset();
    setCreating(true);
  };
  const setSidebarVisible = (visible: boolean) => {
    if (narrow) setDrawerOpen(visible);
    else withViewTransition(() => useLibraryPreferences.setState({ sidebarCollapsed: !visible }));
  };
  const closeDrawer = () => {
    if (narrow) setDrawerOpen(false);
  };

  return (
    <div className="relative isolate flex min-h-0 flex-1 bg-page">
      {narrow && drawerOpen && (
        <div
          aria-hidden="true"
          className={cn(overlayFade, 'absolute inset-0 z-nav bg-scrim')}
          onMouseDown={closeDrawer}
        />
      )}
      {sidebarVisible && (
        <aside
          aria-label="资料侧栏"
          id="library-sidebar"
          className={cn(
            'flex min-h-0 shrink-0 flex-col bg-page',
            narrow &&
              'absolute inset-y-app-inset left-app-inset z-drawer w-sidebar max-w-sheet rounded-panel glass-thick animate-drawer-left',
          )}
          style={narrow ? undefined : { width: resize.width }}
        >
          <LibrarySidebar
            creating={creatingFile}
            onUpload={upload.mutate}
            onCreateOffice={(format) => {
              closeDrawer();
              office.mutate(format);
            }}
            onCollapse={() => setSidebarVisible(false)}
            onCreate={() => {
              closeDrawer();
              startCreate();
            }}
            onOpen={(item) => {
              closeDrawer();
              actions.open(item);
            }}
            onSourceChange={(next) => {
              closeDrawer();
              setOpened(null);
              setSource(next);
            }}
            favorites={favorites}
            items={all}
            source={source}
          />
        </aside>
      )}
      {sidebarVisible && !narrow && (
        <Resizer
          className="bg-transparent"
          defaultValue={248}
          label="调整资料侧栏宽度"
          max={SIDEBAR_MAX_WIDTH}
          min={SIDEBAR_MIN_WIDTH}
          onChange={resize.onChange}
          onResizingChange={resize.onResizingChange}
          value={resize.width}
        />
      )}
      {opened ? (
        <div
          className={cn('flex min-h-0 min-w-0 flex-1', paneBackground)}
          data-file-pane=""
          data-workbench-surface={sidebarVisible && !narrow ? 'surface' : 'page'}
        >
          {!sidebarVisible && (
            <div className="mt-1.5 flex h-row-regular shrink-0 items-center pl-2">
              <IconButton
                aria-controls="library-sidebar"
                aria-expanded={false}
                aria-label="展开资料侧栏"
                onClick={() => setSidebarVisible(true)}
                title="展开资料侧栏"
              >
                <SidebarIcon />
              </IconButton>
            </div>
          )}
          <host.File
            title={
              <LibraryFileMenu
                key={opened.path}
                path={opened.path}
                item={all.find((item) => item.path === opened.path)}
                newFile={opened.newFile ?? false}
                favorite={favorites.includes(opened.path)}
                onRename={actions.rename}
                onToggleFavorite={() => toggleFavorite(opened.path)}
                onOpenChat={() => host.openChat(opened.sessionId)}
              />
            }
            onClose={() => setOpened(null)}
            onOpen={openFile}
            path={opened.path}
            sessionId={opened.sessionId}
          />
        </div>
      ) : (
        <div
          className={cn('catalog-scroll min-h-0 flex-1 overflow-y-auto', paneBackground)}
          data-scrolled={scrolled}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        >
          <div className="@container mx-auto grid w-full max-w-library grid-cols-1 gap-2 px-app pb-8">
            <div
              className={cn(
                'catalog-heading sticky -top-6 z-sticky -mx-app grid gap-4 border-b px-app pt-10 pb-4 transition-colors duration-base',
                paneBackground,
                scrolled ? 'border-line' : 'border-transparent',
              )}
            >
              <header className="flex flex-wrap items-center justify-between gap-app-gap">
                <div className="flex min-w-0 items-center gap-2">
                  <h1 className="min-w-0 truncate text-ui-large-title font-normal">
                    {source === 'all' ? '全部' : librarySourceLabels[source]}
                  </h1>
                  {!sidebarVisible && (
                    <IconButton
                      aria-controls="library-sidebar"
                      aria-expanded={false}
                      aria-label="展开资料侧栏"
                      onClick={() => setSidebarVisible(true)}
                      title="展开资料侧栏"
                    >
                      <SidebarIcon />
                    </IconButton>
                  )}
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <SearchInput
                    aria-label="搜索资料"
                    className="flex-1 sm:w-library-search sm:flex-none"
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={tab === 'web' ? '搜索网站名或域名' : '搜索文件名或对话'}
                    type="search"
                    value={query}
                  />
                  <CreateFileMenu
                    align="end"
                    busy={creatingFile}
                    onCreateNote={startCreate}
                    onCreateOffice={(format) => office.mutate(format)}
                    onUpload={upload.mutate}
                  >
                    <Button disabled={!window.delionBot || creatingFile} variant="accent">
                      <PlusIcon />
                      创建
                    </Button>
                  </CreateFileMenu>
                </div>
              </header>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  aria-label="资料类型"
                  labels={libraryTabLabels}
                  onChange={setTab}
                  options={libraryTabs}
                  value={tab}
                />
                <div className="flex items-center gap-1">
                  <FilterMenu
                    icon={ArrowsUpDownIcon}
                    label="排序"
                    labels={librarySortLabels}
                    onChange={(next: LibrarySort) => useLibraryPreferences.setState({ sort: next })}
                    options={librarySorts}
                    value={sort}
                  />
                  <SegmentedControl
                    aria-label="资料布局"
                    compact
                    icons={{ list: ListBulletIcon, grid: Squares2X2Icon }}
                    labels={{ list: '列表', grid: '网格' }}
                    onChange={(next) => useLibraryPreferences.setState({ layout: next })}
                    options={layouts}
                    value={layout}
                  />
                </div>
              </div>
            </div>
            {!window.delionBot ? (
              <EmptyState title="请在 Delion Bot 桌面端使用资料" />
            ) : tab === 'web' && source !== 'all' ? (
              <EmptyState
                action={
                  <Button onClick={() => setSource('all')} size="sm" variant="secondary">
                    查看全部来源
                  </Button>
                }
                description="网站来自发布记录，不属于对话文件或上传附件。"
                icon={FunnelIcon}
                title="这个来源下没有网站"
              />
            ) : tab === 'web' ? (
              <LibrarySites
                layout={layout}
                now={now}
                openSite={host.openSite}
                query={query}
                sort={sort}
              />
            ) : items.isError ? (
              <ErrorText size="sm">{errorMessage(items.error)}</ErrorText>
            ) : items.isPending ? (
              <LoadingList />
            ) : shown.length ? (
              <ItemsView actions={actions} favorites={favorites} items={shown} now={now} />
            ) : filtered ? (
              <EmptyState
                action={
                  <Button
                    onClick={() => {
                      setTab('all');
                      setSource('all');
                      setQuery('');
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    清除筛选
                  </Button>
                }
                description={all.length ? `共 ${all.length} 项资料，换个条件试试。` : undefined}
                icon={FunnelIcon}
                title="没有符合条件的资料"
              />
            ) : (
              <EmptyState
                action={
                  <CreateFileMenu
                    busy={creatingFile}
                    onCreateNote={startCreate}
                    onCreateOffice={(format) => office.mutate(format)}
                    onUpload={upload.mutate}
                  >
                    <Button disabled={creatingFile} size="sm" variant="secondary">
                      <PlusIcon />
                      创建
                    </Button>
                  </CreateFileMenu>
                }
                description="在随聊中让 Agent 生成文件、上传附件，或新建一篇笔记。"
                icon={RectangleStackIcon}
                title="还没有资料"
              />
            )}
          </div>
        </div>
      )}
      <NameDialog
        busy={create.isPending}
        error={create.error ? errorMessage(create.error) : null}
        onClose={() => setCreating(false)}
        onSubmit={(name) => create.mutate(name)}
        request={creating ? createRequest : null}
      />
      <NameDialog
        busy={rename.isPending}
        error={rename.error ? errorMessage(rename.error) : null}
        onClose={() => setRenaming(null)}
        onSubmit={(name) => renaming && rename.mutate({ item: renaming.item, name })}
        request={renaming?.request ?? null}
      />
      <ConfirmDialog
        busy={remove.isPending}
        confirmLabel="移动到回收站"
        description={removing ? `「${removing.name}」会移到系统回收站，可以从那里恢复。` : ''}
        destructive
        onConfirm={() => removing && remove.mutate(removing)}
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title="移动到回收站？"
      />
    </div>
  );
}
