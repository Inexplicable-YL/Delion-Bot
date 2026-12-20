import { t as i18nT } from '../../../core/protocol/i18n';
import {
  ArrowDownTrayIcon as Download,
  ArrowTopRightOnSquareIcon as ExternalLink,
  ArrowTopRightOnSquareIcon as SquareArrowOutUpRight,
  ArrowUpTrayIcon as Upload,
  Bars3BottomRightIcon as PanelRightOpen,
  CommandLineIcon,
  ClipboardDocumentIcon,
  DocumentDuplicateIcon,
  DocumentIcon,
  ScissorsIcon,
  CloudIcon as Cloud,
  DocumentArrowUpIcon as FileInput,
  DocumentPlusIcon as FilePlus2,
  EllipsisHorizontalIcon as Ellipsis,
  ExclamationTriangleIcon as TriangleAlert,
  FolderArrowDownIcon as FolderInput,
  FolderIcon as FolderKanban,
  FolderOpenIcon as FolderOpen,
  FolderPlusIcon as FolderPlus,
  PencilIcon as Pencil,
  TrashIcon as Trash2,
} from '@heroicons/react/24/outline';
import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useDebounce } from 'use-debounce';
import { type WorkspaceEntry, hiddenWorkspaceNames } from '../contract';
import { Explorer, type ExplorerItem, type ExplorerPending } from '../../../ui/Explorer';
import { isChatStoragePath } from './entry-path';
import { useWorkspaceStore } from './store';
import { workspaceClient } from './client';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';
import type { EntryAction } from './entry-actions';
import { remoteAccent } from '../../remotes/view';
import { remoteTitle, useRemoteTree } from '../../remotes/view';
import { showToast } from '../../../ui/Toast';
import { cn } from '../../../ui/cn';
import { ErrorText } from '../../../ui/Alert';
import { Spinner } from '../../../ui/Spinner';
import { IconButton } from '../../../ui/IconButton';
import { errorMessage } from '../../../core/protocol/contract';

export type { EntryAction };

const CONNECT_HINT_DELAY_MS = 200;
const emptyExcludedIds: string[] = [];

function ConnectingHint() {
  const [slow, setSlow] = useState(false);
  const wait = (element: HTMLParagraphElement | null) => {
    if (!element || slow) return;
    const timer = window.setTimeout(() => setSlow(true), CONNECT_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  };
  return (
    <p
      ref={wait}
      className={cn(
        slow ? 'flex' : 'hidden',
        'items-center gap-2 px-3 py-3 text-ui-subhead text-ink-2',
      )}
      role="status"
    >
      <Spinner size="sm" />
      {i18nT('workspace.connecting_to_remote_end')}
    </p>
  );
}

export function ProjectFileTree({
  entries: baseEntries,
  rootId,
  selected,
  expanded,
  onExpand,
  onSelect,
  onAction: onEntryAction,
  onBatchAction,
  onMove,
  canDrop,
  onImportFiles,
  onOpenToSide,
  onOpenTerminal,
  onOpenProject,
  onRemoteAction,
  query,
  excludeIds = emptyExcludedIds,
  pending,
  onActivate,
  onMarkedChange,
  comfortable,
}: {
  entries: WorkspaceEntry[];
  rootId: string | null;
  selected: string | null;
  expanded: string[];
  onExpand: (id: string, open: boolean) => void;
  onSelect: (id: string) => void;
  onAction: (action: EntryAction, id: string | null) => void;
  onBatchAction?: (action: 'move' | 'remove', ids: string[]) => void;
  onMove?: (dragIds: string[], targetId: string | null) => void;
  canDrop?: (dragId: string, targetId: string) => boolean;
  onImportFiles?: (files: File[], targetId: string | null) => void;
  onOpenToSide?: (id: string) => void;
  onOpenTerminal?: (cwd: string) => void;
  onOpenProject?: (id: string) => void;
  onRemoteAction?: (action: 'download' | 'open' | 'upload', id: string) => void;
  query: string;
  excludeIds?: string[];
  pending?: ExplorerPending | null;
  onActivate?: (id: string) => void;
  onMarkedChange?: (ids: string[]) => void;
  comfortable?: boolean;
}) {
  const afterMenuClose = useAfterMenuClose();
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const [localError, setLocalError] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<{
    rootId: string | null;
    item: ExplorerItem;
    path: string;
    cut: boolean;
  } | null>(null);
  const trimmedQuery = query.trim();
  const [term] = useDebounce(trimmedQuery, 250);
  const search = useQuery({
    queryKey: ['workspace', 'search-local', rootId, term],
    queryFn: ({ signal }) => {
      signal.addEventListener(
        'abort',
        () => void workspaceClient.searchLocal({ rootId, query: '' }).catch(() => {}),
      );
      return workspaceClient.searchLocal({ rootId, query: term });
    },
    enabled: Boolean(term) && Boolean(window.nisyro),
  });
  const searching = trimmedQuery !== '';
  const searchEntries = search.data && term === trimmedQuery ? search.data : [];
  const entries = searchEntries.length
    ? [...new Map([...baseEntries, ...searchEntries].map((item) => [item.id, item])).values()]
    : baseEntries;
  const ids = new Set(expanded);
  if (rootId) ids.add(rootId);
  const parents = new Map(entries.map((item) => [item.id, item.parentId]));
  const belongs = (id: string) => {
    const seen = new Set<string>();
    let current: string | null | undefined = id;
    while (current !== undefined && !seen.has(current ?? '')) {
      if (current === rootId) return true;
      if (current === null) return false;
      seen.add(current);
      current = parents.get(current);
      if (current && current !== rootId && !ids.has(current)) return false;
    }
    return false;
  };
  const directoryIds = entries
    .filter(
      (item) =>
        ids.has(item.id) &&
        belongs(item.id) &&
        !item.remoteId &&
        (item.kind === 'folder' || item.kind === 'project'),
    )
    .map((item) => item.id);
  const directoriesKey = directoryIds.sort().join('\0');
  const owner = useId();
  const excluded = new Set(excludeIds);
  const children = new Map<string | null, WorkspaceEntry[]>();
  for (const entry of entries) {
    const group = children.get(entry.parentId) ?? [];
    group.push(entry);
    children.set(entry.parentId, group);
  }
  const included = new Set<string>();
  const queue = [rootId];
  while (queue.length) {
    for (const entry of children.get(queue.pop()!) ?? []) {
      if (excluded.has(entry.id) || included.has(entry.id) || hiddenWorkspaceNames.has(entry.name))
        continue;
      included.add(entry.id);
      queue.push(entry.id);
    }
  }
  const visible = entries.filter((entry) => included.has(entry.id));
  const runFileCommand = (title: string, command: () => Promise<unknown> | undefined) => {
    void Promise.resolve(command()).catch((cause: unknown) =>
      showToast({ variant: 'error', title, description: errorMessage(cause) }),
    );
  };
  const remote = useRemoteTree(
    entries.filter((e) => included.has(e.id) || e.id === rootId),
    expanded,
    rootId,
  );
  const [[releaseTree, holdDirectories]] = useState(() => {
    let key: string | null = null;
    return [
      (element: HTMLDivElement | null) => {
        if (!element) return;
        const stopWatching = remote.watch();
        return () => {
          key = null;
          stopWatching();
          void useWorkspaceStore.getState().holdDirectories(owner, []);
        };
      },
      (next: string, ids: string[]) => {
        if (key === next) return;
        key = next;
        void useWorkspaceStore
          .getState()
          .holdDirectories(owner, ids)
          .catch((error: unknown) => setLocalError(errorMessage(error)));
      },
    ] as const;
  });
  const updateTree = () => {
    remote.reportDirectories();
    holdDirectories(directoriesKey, directoryIds);
  };
  const nodes: ExplorerItem[] = visible.map((e) => {
    const accent = e.remoteId ? remoteAccent(e.remoteId, 'text') : undefined;
    return {
      id: e.id,
      parentId: e.parentId === rootId ? null : e.parentId,
      name: e.name,
      project: e.kind === 'project',
      container: e.kind === 'folder' || e.kind === 'project',
      icon: e.remoteId ? Cloud : undefined,
      title:
        e.remoteId && e.path ? remoteTitle(remote.destinations[e.remoteId], e.path) : undefined,
      readOnly: Boolean(e.remoteId),
      gitIgnored: e.gitIgnored,
      accent,
    };
  });
  const all = [...nodes, ...remote.items];
  let filtered = all;
  let open = expanded;
  if (query.trim()) {
    const parents = new Map(all.map((node) => [node.id, node.parentId]));
    const keep = new Set(
      all
        .filter((n) => n.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
        .map((n) => n.id),
    );
    for (const id of keep) {
      let parent = parents.get(id);
      while (parent && !keep.has(parent)) {
        keep.add(parent);
        parent = parents.get(parent);
      }
    }
    filtered = all.filter((n) => keep.has(n.id));
    open = [...keep];
  }
  const remoteIds = new Set(remote.items.map((item) => item.id));
  const remoteDirs = new Set(remote.items.filter((item) => item.container).map((item) => item.id));
  const rememberResult = (id: string) => {
    const result = entries.find((item) => item.id === id);
    if (!result || baseEntries.some((item) => item.id === id)) return;
    const byId = new Map(searchEntries.map((item) => [item.id, item]));
    const chain: WorkspaceEntry[] = [];
    let current: WorkspaceEntry | undefined = result;
    while (current && !chain.some((item) => item.id === current!.id)) {
      chain.push(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    useWorkspaceStore.getState().rememberEntries(chain.reverse());
  };
  const onAction = (action: EntryAction, id: string | null) => {
    if (id) rememberResult(id);
    onEntryAction(action, id);
  };
  const selectNode = (id: string) => {
    if (remoteDirs.has(id)) {
      onExpand(id, !expanded.includes(id));
      return;
    }
    rememberResult(id);
    onSelect(id);
  };
  const runRemote = (action: 'download' | 'open' | 'upload', id: string) =>
    onRemoteAction?.(action, id);
  const menuTrigger = (name: string) => (
    <DropdownMenuTrigger asChild>
      <IconButton
        size="sm"

        aria-label={i18nT('workspace.operations_for', { value0: name })}
      >
        <Ellipsis />
      </IconButton>
    </DropdownMenuTrigger>
  );

  const openToSideItem = (id: string) => (
    <DropdownMenuItem
      onSelect={() => {
        rememberResult(id);
        onOpenToSide?.(id);
      }}
    >
      <PanelRightOpen />
      {i18nT('workspace.open_to_the_side')}
    </DropdownMenuItem>
  );

  const rootPath = entries.find((entry) => entry.id === rootId)?.path;
  const paths = new Map(visible.map((entry) => [entry.id, entry.path ?? entry.id]));
  const pasteItem = (target: string | null) => (
    <DropdownMenuItem
      disabled={
        !clipboard ||
        clipboard.rootId !== rootId ||
        (clipboard.item.container &&
          target !== null &&
          (target === clipboard.item.id || canDrop?.(clipboard.item.id, target) === false)) ||
        (clipboard.cut && clipboard.item.parentId === target)
      }
      onSelect={() => {
        if (!clipboard) return;
        if (target) rememberResult(target);
        if (clipboard.cut) {
          onMove?.([clipboard.item.id], target ?? rootId);
          setClipboard(null);
        } else {
          runFileCommand(i18nT('workspace.paste_failed'), async () => {
            if (clipboard.item.container)
              await workspaceClient.copyFolder({
                id: clipboard.item.id,
                parentId: target ?? rootId,
              });
            else
              await workspaceClient.importDroppedFiles({
                parentId: target ?? rootId,
                paths: [clipboard.path],
              });
            await useWorkspaceStore.getState().refresh();
            if (target) onExpand(target, true);
          });
        }
      }}
    >
      <ClipboardDocumentIcon />
      {i18nT('workspace.paste')}
    </DropdownMenuItem>
  );

  const entryItems = (item: ExplorerItem) => {
    const path = paths.get(item.id) ?? item.id;
    const chat = isChatStoragePath(directory, path);
    const copyPath = (value: string) =>
      runFileCommand(i18nT('workspace.failed_to_copy_path'), () =>
        navigator.clipboard.writeText(value),
      );
    const stage = (cut: boolean) => {
      rememberResult(item.id);
      setClipboard({ rootId, item, path, cut });
    };
    return (
      <>
        {item.container ? (
          <>
            <DropdownMenuItem
              onSelect={() => afterMenuClose.defer(() => onAction('folder', item.id))}
            >
              <FolderPlus />
              {i18nT('workspace.new_folder')}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => afterMenuClose.defer(() => onAction('note', item.id))}
            >
              <FilePlus2 />
              {i18nT('workspace.new_file')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction('import', item.id)}>
              <FileInput />
              {i18nT('workspace.import_local_files')}
            </DropdownMenuItem>
            {!item.project && (
              <DropdownMenuItem onSelect={() => onAction('promote', item.id)}>
                <FolderKanban />
                {i18nT('workspace.carried_out_as_a')}
              </DropdownMenuItem>
            )}

            {!chat && <DropdownMenuSeparator />}
            {!chat && onOpenTerminal && !item.project && (
              <DropdownMenuItem onSelect={() => onOpenTerminal(path)}>
                <CommandLineIcon />
                {i18nT('workspace.open_in_terminal')}
              </DropdownMenuItem>
            )}
          </>
        ) : (
          <>
            {onOpenToSide && openToSideItem(item.id)}
            <DropdownMenuItem
              onSelect={() =>
                runFileCommand(i18nT('workspace.open_failed'), () =>
                  workspaceClient.openFile(item.id),
                )
              }
            >
              <ExternalLink />
              {i18nT('workspace.open_with_default_app')}
            </DropdownMenuItem>
          </>
        )}
        {!chat && (
          <DropdownMenuItem
            onSelect={() =>
              runFileCommand(i18nT('workspace.positioning_failed'), () =>
                workspaceClient.openLocal(item.id),
              )
            }
          >
            <FolderOpen />
            {item.container
              ? i18nT('workspace.open_with_default_app')
              : i18nT('workspace.show_in_folder')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!onMove} onSelect={() => stage(true)}>
          <ScissorsIcon />
          {i18nT('workspace.cut')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => stage(false)}>
          <DocumentDuplicateIcon />
          {i18nT('workspace.copy')}
        </DropdownMenuItem>
        {pasteItem(item.container ? item.id : item.parentId)}
        <DropdownMenuSeparator />
        {!chat && (
          <DropdownMenuItem onSelect={() => copyPath(path)}>
            <FilePlus2 />
            {i18nT('workspace.copy_absolute_path')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            copyPath(rootPath ? path.slice(rootPath.replace(/[\\/]+$/, '').length + 1) : item.name)
          }
        >
          <DocumentIcon />
          {i18nT('workspace.copy_relative_path')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    );
  };
  const batchMenu = (item: ExplorerItem, ids: string[]) => {
    const files = filtered.filter((node) => ids.includes(node.id) && !node.container);
    const runBatch = (action: 'move' | 'remove') => {
      ids.forEach(rememberResult);
      afterMenuClose.defer(() => onBatchAction?.(action, ids));
    };
    return (
      <DropdownMenu>
        {menuTrigger(item.name)}
        <DropdownMenuContent align="start" onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}>
          {files.length > 0 && (
            <>
              <DropdownMenuItem
                onSelect={() =>
                  runFileCommand(i18nT('workspace.download_failed'), () =>
                    workspaceClient.downloadFiles(files.map((file) => file.id)),
                  )
                }
              >
                <Download />
                {i18nT('workspace.download')}
                {files.length}
                {i18nT('workspace.files')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  runFileCommand(i18nT('workspace.open_failed'), () =>
                    Promise.all(files.map((file) => workspaceClient.openFile(file.id))),
                  )
                }
              >
                <ExternalLink />
                {i18nT('workspace.open_with_default_app')}
              </DropdownMenuItem>
              {onOpenToSide && (
                <DropdownMenuItem
                  onSelect={() =>
                    files.forEach((file) => {
                      rememberResult(file.id);
                      onOpenToSide(file.id);
                    })
                  }
                >
                  <PanelRightOpen />
                  {i18nT('workspace.open_to_the_side')}
                </DropdownMenuItem>
              )}
            </>
          )}
          {onBatchAction && (
            <>
              <DropdownMenuItem onSelect={() => runBatch('move')}>
                <FolderInput />
                {i18nT('workspace.move_to_2')}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => runBatch('remove')}>
                <Trash2 />
                {filtered.some((node) => node.project && ids.includes(node.id))
                  ? i18nT('workspace.remove')
                  : i18nT('workspace.move_to_trash')}{' '}
                {ids.length}
                {i18nT('workspace.item')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const remoteMenu = (item: ExplorerItem) => (
    <DropdownMenu>
      {menuTrigger(item.name)}
      <DropdownMenuContent align="start">
        {item.container ? (
          <DropdownMenuItem onSelect={() => runRemote('upload', item.id)}>
            <Upload />
            {i18nT('workspace.upload_local_files')}
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem onSelect={() => runRemote('download', item.id)}>
              <Download />
              {i18nT('workspace.download_to_local')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => runRemote('open', item.id)}>
              <ExternalLink />
              {i18nT('workspace.open_with_default_app')}
            </DropdownMenuItem>
          </>
        )}
        {!item.container && onOpenToSide && openToSideItem(item.id)}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="contents" ref={releaseTree}>
      {(localError ?? (search.error ? errorMessage(search.error) : null)) && (
        <ErrorText className="px-3 py-2">{localError ?? errorMessage(search.error)}</ErrorText>
      )}
      {searching && search.isFetching && (
        <p role="status" className="px-3 py-2 text-ui-subhead text-ink-2">
          {i18nT('workspace.searching')}
        </p>
      )}
      {remote.degraded && (
        <p className="flex items-start gap-1.5 px-3 py-2 text-ui-subhead wrap-anywhere text-ink-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{remote.degraded}</span>
        </p>
      )}
      {remote.status && (
        <p className="px-3 py-2 text-ui-subhead wrap-anywhere text-ink-2" role="status">
          {remote.status}
        </p>
      )}
      {remote.connecting && <ConnectingHint />}
      <Explorer
        comfortable={comfortable}
        onTreeCommit={updateTree}
        onMarkedChange={onMarkedChange}
        label={i18nT('workspace.my_content')}
        items={filtered}
        selected={selected}
        expanded={open}
        onExpand={onExpand}
        onSelect={selectNode}
        onMove={
          onMove
            ? (drag, target) => {
                drag.forEach(rememberResult);
                if (target) rememberResult(target);
                onMove(drag, target);
              }
            : undefined
        }
        canDrop={canDrop}
        onImportFiles={onImportFiles}
        onOpenToSide={
          onOpenToSide
            ? (id) => {
                rememberResult(id);
                onOpenToSide(id);
              }
            : undefined
        }
        sortItems
        onActivate={
          onActivate
            ? (id) => {
                rememberResult(id);
                onActivate(id);
              }
            : undefined
        }
        pending={
          pending && { ...pending, parentId: pending.parentId === rootId ? null : pending.parentId }
        }
        actions={(item, selection) =>
          selection.length > 1 ? (
            batchMenu(item, selection)
          ) : remoteIds.has(item.id) ? (
            onRemoteAction ? (
              remoteMenu(item)
            ) : null
          ) : (
            <DropdownMenu>
              {menuTrigger(item.name)}
              <DropdownMenuContent align="start" onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}>
                {item.project && onOpenProject && (
                  <DropdownMenuItem onSelect={() => onOpenProject(item.id)}>
                    <SquareArrowOutUpRight />
                    {i18nT('workspace.open_project')}
                  </DropdownMenuItem>
                )}

                {!item.readOnly && entryItems(item)}
                <DropdownMenuItem onSelect={() => onAction('rename', item.id)}>
                  <Pencil />
                  {i18nT('workspace.rename_2')}
                </DropdownMenuItem>
                {!item.readOnly && (
                  <DropdownMenuItem onSelect={() => onAction('move', item.id)}>
                    <FolderInput />
                    {i18nT('workspace.move_to_2')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => onAction('remove', item.id)}
                >
                  <Trash2 />
                  {item.project
                    ? i18nT('workspace.remove_project')
                    : i18nT('workspace.move_to_recycle_bin')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )
        }
      />
    </div>
  );
}
