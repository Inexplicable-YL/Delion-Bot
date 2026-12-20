import { getLocale, t as i18nT } from '../../../core/protocol/i18n';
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
  title: 'library.create_new_note',
  description: 'library.the_note_will_be',
  confirmLabel: 'library.create_a_note',
  initialName: 'library.new_notes_md',
};

async function createNote(input: string) {
  const name = noteFileName(input);
  const chat = await agentClient['create-session']({ projectId: null });
  if (!chat.sessionId) throw new Error(i18nT('library.couldn_t_create_chat'));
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
      <span className="sr-only">{i18nT('library.reading_data')}</span>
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
        <Button aria-label={`${label}：${i18nT(labels[value])}`} size="sm" variant="ghost">
          <Icon />
          {i18nT(labels[value])}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup onValueChange={(next) => onChange(next as T)} value={value}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {i18nT(labels[option])}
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
  name: (a, b) => siteTitle(a).localeCompare(siteTitle(b), getLocale(), { numeric: true }),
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
    return (
      <EmptyState
        title={i18nT('library.no_website_has_been')}
        description={i18nT('library.successfully_published_websites_will')}
      />
    );
  const shown = sites.data.filter((site) => matches(site, query)).toSorted(siteOrder[sort]);
  if (!shown.length)
    return (
      <EmptyState
        title={i18nT('library.no_matching_sites')}
        description={i18nT('library.try_changing_the_keywords')}
      />
    );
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
      showToast({
        variant: 'error',
        title: i18nT('library.failed_to_create_file'),
        description: errorMessage(error),
      }),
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
      showToast({
        variant: 'error',
        title: i18nT('library.file_upload_failed'),
        description: errorMessage(error),
      }),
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
      showToast({
        variant: 'error',
        title: i18nT('library.couldn_t_move_to'),
        description: errorMessage(error),
      }),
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
          title: i18nT('library.rename'),
          description: i18nT('library.only_the_file_name'),
          confirmLabel: i18nT('library.rename'),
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
          aria-label={i18nT('library.data_sidebar')}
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
          label={i18nT('library.adjust_data_sidebar_width')}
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
                aria-label={i18nT('library.expand_the_data_sidebar')}
                onClick={() => setSidebarVisible(true)}
                title={i18nT('library.expand_the_data_sidebar')}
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
                    {source === 'all' ? i18nT('library.all') : i18nT(librarySourceLabels[source])}
                  </h1>
                  {!sidebarVisible && (
                    <IconButton
                      aria-controls="library-sidebar"
                      aria-expanded={false}
                      aria-label={i18nT('library.expand_the_data_sidebar')}
                      onClick={() => setSidebarVisible(true)}
                      title={i18nT('library.expand_the_data_sidebar')}
                    >
                      <SidebarIcon />
                    </IconButton>
                  )}
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <SearchInput
                    aria-label={i18nT('library.search_information')}
                    className="flex-1 sm:w-library-search sm:flex-none"
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={
                      tab === 'web'
                        ? i18nT('library.search_website_name_or')
                        : i18nT('library.search_file_name_or')
                    }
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
                    <Button disabled={!window.nisyro || creatingFile} variant="accent">
                      <PlusIcon />
                      {i18nT('library.create')}
                    </Button>
                  </CreateFileMenu>
                </div>
              </header>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  aria-label={i18nT('library.data_type')}
                  labels={
                    Object.fromEntries(
                      libraryTabs.map((id) => [id, i18nT(libraryTabLabels[id])]),
                    ) as Record<LibraryTab, string>
                  }
                  onChange={setTab}
                  options={libraryTabs}
                  value={tab}
                />
                <div className="flex items-center gap-1">
                  <FilterMenu
                    icon={ArrowsUpDownIcon}
                    label={i18nT('library.sort')}
                    labels={librarySortLabels}
                    onChange={(next: LibrarySort) => useLibraryPreferences.setState({ sort: next })}
                    options={librarySorts}
                    value={sort}
                  />
                  <SegmentedControl
                    aria-label={i18nT('library.data_layout')}
                    compact
                    icons={{ list: ListBulletIcon, grid: Squares2X2Icon }}
                    labels={{ list: i18nT('library.list'), grid: i18nT('library.grid') }}
                    onChange={(next) => useLibraryPreferences.setState({ layout: next })}
                    options={layouts}
                    value={layout}
                  />
                </div>
              </div>
            </div>
            {!window.nisyro ? (
              <EmptyState title={i18nT('library.please_use_the_data')} />
            ) : tab === 'web' && source !== 'all' ? (
              <EmptyState
                action={
                  <Button onClick={() => setSource('all')} size="sm" variant="secondary">
                    {i18nT('library.view_all_sources')}
                  </Button>
                }
                description={i18nT('library.the_website_is_from')}
                icon={FunnelIcon}
                title={i18nT('library.there_is_no_website')}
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
                    {i18nT('library.clear_filters')}
                  </Button>
                }
                description={
                  all.length
                    ? i18nT('library.there_are_items_in', { value0: all.length })
                    : undefined
                }
                icon={FunnelIcon}
                title={i18nT('library.no_matching_data_2')}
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
                      {i18nT('library.create')}
                    </Button>
                  </CreateFileMenu>
                }
                description={i18nT('library.let_the_agent_generate')}
                icon={RectangleStackIcon}
                title={i18nT('library.no_information_yet')}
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
        confirmLabel={i18nT('library.move_to_trash')}
        description={removing ? i18nT('library.will_be_moved_to', { value0: removing.name }) : ''}
        destructive
        onConfirm={() => removing && remove.mutate(removing)}
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title={i18nT('library.move_to_trash_2')}
      />
    </div>
  );
}
