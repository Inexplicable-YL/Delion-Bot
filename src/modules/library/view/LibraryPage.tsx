import { useState } from 'react';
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
import { agentClient, useSessions } from '../../chat/view';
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
import { SearchInput } from '../../../ui/SearchInput';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Skeleton } from '../../../ui/Skeleton';
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import type { LibraryItem } from '../contract';
import { refreshLibrary, useLibraryItems } from './client';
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
import { NameDialog, type NameRequest } from './NameDialog';
import { useLibraryPreferences, type LibraryLayout } from './preferences';

export interface LibraryHost {
  openFile: (path: string, sessionId: string) => void;
  openChat: (sessionId: string) => void;
}

const layouts = ['list', 'grid'] as const satisfies readonly LibraryLayout[];
const sourceFilters = ['all', 'share', 'upload', 'reply'] as const;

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

export function LibraryPage({ host }: { host: LibraryHost }) {
  const queryClient = useQueryClient();
  const workspaceHost = useWorkspaceHost();
  const now = useNow(60_000);
  const items = useLibraryItems();
  const { layout, sort, favorites, toggleFavorite } = useLibraryPreferences();
  const [tab, setTab] = useState<LibraryTab>('all');
  const [source, setSource] = useState<LibrarySourceFilter>('all');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ item: LibraryItem; request: NameRequest } | null>(
    null,
  );
  const [removing, setRemoving] = useState<LibraryItem | null>(null);

  const create = useMutation({
    mutationFn: createNote,
    networkMode: 'always',
    onSuccess: ({ path, sessionId }) => {
      setCreating(false);
      void refreshLibrary(queryClient);
      host.openFile(path, sessionId);
    },
  });
  const rename = useMutation({
    mutationFn: async ({ item, name }: { item: LibraryItem; name: string }) => {
      const result = await updateEntry(item.path, { name }, workspaceHost);
      if (favorites.includes(item.path) && result.toPath) {
        toggleFavorite(item.path);
        toggleFavorite(result.toPath);
      }
    },
    networkMode: 'always',
    onSuccess: () => {
      setRenaming(null);
      void refreshLibrary(queryClient);
    },
  });
  const remove = useMutation({
    mutationFn: (item: LibraryItem) => workspaceClient.remove(item.path),
    networkMode: 'always',
    onSuccess: (_, item) => {
      if (favorites.includes(item.path)) toggleFavorite(item.path);
      setRemoving(null);
      void refreshLibrary(queryClient);
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '移到回收站失败', description: errorMessage(error) }),
  });

  const actions: LibraryItemActions = {
    open: (item) => host.openFile(item.path, item.sessionId),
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

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page">
      <div className="mx-auto grid w-full max-w-library gap-app-gap p-app">
        <header className="flex flex-wrap items-start justify-between gap-app-gap">
          <div className="grid gap-1">
            <h1 className="text-ui-large-title">资料</h1>
            <p className="text-ui-callout text-ink-2">
              随聊中产出的文件、上传的附件和回复里的图片都汇集在这里。
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <SearchInput
              aria-label="搜索资料"
              className="flex-1 sm:w-library-search sm:flex-none"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索文件名或对话"
              type="search"
              value={query}
            />
            <Button
              disabled={!window.delionBot}
              onClick={() => {
                create.reset();
                setCreating(true);
              }}
              variant="accent"
            >
              <PlusIcon />
              新建笔记
            </Button>
          </div>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="max-w-full overflow-x-auto">
            <SegmentedControl
              aria-label="资料类型"
              labels={libraryTabLabels}
              onChange={setTab}
              options={libraryTabs}
              value={tab}
            />
          </div>
          <div className="flex items-center gap-1">
            <FilterMenu
              icon={FunnelIcon}
              label="来源"
              labels={librarySourceLabels}
              onChange={setSource}
              options={sourceFilters}
              value={source}
            />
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
        {!window.delionBot ? (
          <EmptyState title="请在 Delion Bot 桌面端使用资料" />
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
              <Button onClick={() => setCreating(true)} size="sm" variant="secondary">
                <PlusIcon />
                新建笔记
              </Button>
            }
            description="在随聊中让 Agent 生成文件、上传附件，或新建一篇笔记。"
            icon={RectangleStackIcon}
            title="还没有资料"
          />
        )}
      </div>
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
        confirmLabel="移到回收站"
        description={removing ? `「${removing.name}」会移到系统回收站，可以从那里恢复。` : ''}
        destructive
        onConfirm={() => removing && remove.mutate(removing)}
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title="移到回收站？"
      />
    </div>
  );
}
