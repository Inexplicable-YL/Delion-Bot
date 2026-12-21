import { useState } from 'react';
import {
  ArrowUpTrayIcon as Upload,
  ChevronDoubleUpIcon as ChevronsDownUp,
  CodeBracketIcon,
  CommandLineIcon,
  DocumentArrowUpIcon as FileInput,
  DocumentPlusIcon as FilePlus2,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon as FolderPlus,
  GlobeAltIcon as Globe,
  PlusIcon as Plus,
  ShareIcon,
} from '@heroicons/react/24/outline';
import type { TabId } from '../../../core/protocol/workbench';
import {
  FileTimeline,
  ProjectChanges,
  ProjectTimeline,
  reviewedProjectPath,
} from '../../../modules/review/view';
import { hiddenWorkspaceNames, type WorkspaceEntry } from '../../../modules/workspace/contract';
import { parseRemoteNodeId } from '../../../modules/remotes/contract';
import { Button } from '../../../ui/Button';
import { showToast } from '../../../ui/Toast';
import { PanelHeader } from '../../../ui/PanelHeader';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { SearchInput } from '../../../ui/SearchInput';
import { SidebarIcon } from '../../../ui/SidebarIcon';
import { SidebarCreateButton, SidebarSection } from '../../../ui/SidebarSection';
import { Resizer } from '../../../ui/Resizer';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../ui/DropdownMenu';
import { useTerminalStore } from '../../../modules/terminal/view';
import { ProjectFileTree, type EntryAction } from '../../../modules/workspace/view';
import { useSessionTitle } from '../../../modules/chat/view';
import { chatUploadsPath, sessionShare } from './share-library';
import { SessionAttachments } from './SessionAttachments';
import type { ExplorerPending } from '../../../ui/Explorer';
import { useRemoteActivity } from '../../../modules/remotes/view';
import { RemoteConnectionTip } from '../navigation/RemoteConnectionTip';
import { useRemoteConnections } from '../../../modules/remotes/view';
import { ancestorChainOf, useTreeState } from '../navigation/store';
import { useNavigationStore as useAppNavigation } from '../navigation/view';
import {
  importDroppedFiles,
  importFromDialog,
  isDescendant,
  moveEntries,
  promoteEntry,
  runEntryWork,
  useEntryDialog,
  useWorkspaceHost,
} from '../../../modules/workspace/view';
import { usePreferenceWidth } from '../shell/preferences';
import { useMobileDrawer } from '../shell/mobile-drawer';
import { RemotePortsDialog } from '../../../modules/remotes/view';
import { openTarget } from './open-target';
import { useWorkbenchLayout } from './layout-store';
import { findGroup } from './layout-schema';
import { setExplorerVisible, useExplorerState, useExplorerVisible } from './ExplorerState';
import { explorerWidth } from './explorer-width';
import { useViewportWidth } from '../../../ui/use-viewport-width';
import { cn } from '../../../ui/cn';
import { overlayFade } from '../../../ui/motion';
import { IconButton } from '../../../ui/IconButton';
import { draggedEntryIds, explorerDragType } from '../../../ui/Explorer';
import { localPathsOf, workspaceClient, useWorkspaceStore } from '../../../modules/workspace/view';
import { remotesClient } from '../../../modules/remotes/view';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

const SIDEBAR_MIN_WIDTH = 160;
const SIDEBAR_MAX_WIDTH = 360;

export function currentContainerOf(activeKey: string | null, rootId: string | null): string | null {
  const byId = new Map(
    useWorkspaceStore.getState().workspace.entries.map((entry) => [entry.id, entry]),
  );
  const withinRoot = (id: string): boolean => {
    if (!rootId) return true;
    const seen = new Set<string>();
    for (
      let current = byId.get(id);
      current && !seen.has(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined
    ) {
      if (current.id === rootId) return true;
      seen.add(current.id);
    }
    return false;
  };
  const entry = activeKey ? byId.get(activeKey) : undefined;
  if (!entry) return rootId;
  const folder = entry.kind === 'folder' || entry.kind === 'project' ? entry.id : entry.parentId;
  return folder && withinRoot(folder) ? folder : rootId;
}

function withinDirectory(directory: string, path: string): string | null {
  const normalize = (value: string) => {
    const slashed = value.replaceAll('\\', '/').replace(/\/$/, '');
    return /^[a-z]:/i.test(slashed) ? slashed.toLowerCase() : slashed;
  };
  return normalize(path).startsWith(`${normalize(directory)}/`) ? path : null;
}

function ProjectOpenMenu({ project }: { project: WorkspaceEntry }) {
  const open = (target: 'explorer' | 'vscode') => {
    void workspaceClient.openProjectDirectory({ id: project.id, target }).catch((cause: unknown) =>
      showToast({
        variant: 'error',
        title: t('shell.couldn_t_open_project'),
        description: errorMessage(cause),
      }),
    );
  };
  const label = t('shell.open_project');
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton size="sm" className="[&_svg]:size-3.75" aria-label={label} title={label}>
          <FolderOpenIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {!project.remoteId && (
          <DropdownMenuItem onSelect={() => open('explorer')}>
            <FolderOpenIcon />
            {window.nisyro?.platform === 'darwin' ? 'Finder' : t('shell.explorer')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => open('vscode')}>
          <CodeBracketIcon />
          {project.remoteId ? t('shell.vs_code_ssh') : 'VS Code'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkbenchExplorer({
  projectId,
  sessionId,
  activeDocKey,
  activeTab,
  onAction,
  onOpenDocument,
  onOpenToSide,
  onCreated,
}: {
  projectId: string | null;
  sessionId: string | null;
  activeDocKey: string | null;
  activeTab: TabId | null;
  onAction: (action: EntryAction, id: string | null) => void;
  onOpenDocument: (key: string) => void;
  onOpenToSide: (key: string) => void;
  onCreated: (entry: WorkspaceEntry) => void;
}) {
  const entries = useWorkspaceStore((s) => s.workspace.entries);
  const host = useWorkspaceHost();
  const storageDirectory = useWorkspaceStore((s) => s.workspace.directory);
  const sessionTitle = useSessionTitle(sessionId);
  const share =
    sessionId && storageDirectory
      ? sessionShare({
          directory: storageDirectory,
          sessionId,
          title: sessionTitle ?? '',
          focusedTab: activeTab,
          loaded: entries,
        })
      : null;
  const rootId = entries.some((entry) => entry.id === projectId) ? projectId : null;
  const root = entries.find((e) => e.id === rootId);
  const title = projectId
    ? (root?.name ?? t('shell.projects_and_folders'))
    : (share?.title ?? t('shell.new_chat'));
  const remoteRoot = Boolean(root?.remoteId);
  const fileRoot = share?.rootId ?? rootId;
  const hasFiles = (share?.entries ?? entries).some(
    (entry) => entry.parentId === fileRoot && !hiddenWorkspaceNames.has(entry.name),
  );
  const connections = useRemoteConnections();
  const activity = useRemoteActivity((s) => s.byProject);
  const selected = useTreeState((s) => s.selected);
  const expanded = useTreeState((s) => s.expanded);
  const query = useTreeState((s) => s.query);
  const pendingCreate = useTreeState((s) => s.pendingCreate);
  const { width, onChange } = usePreferenceWidth('workspaceSidebarWidth');
  const narrow = useExplorerState((s) => s.narrow);
  const visible = useExplorerVisible();
  const viewportWidth = useViewportWidth();
  const [mode, setMode] = useState<'files' | 'changes'>('files');
  const [draggingFiles, setDraggingFiles] = useState(false);
  const changesProjectId = root?.kind === 'project' && root.path && !remoteRoot ? root.id : null;
  const showChanges = changesProjectId !== null && mode === 'changes';
  const [marked, setMarked] = useState<string[]>([]);
  const shareSelected =
    share && activeDocKey && share.entries.some((entry) => entry.id === activeDocKey)
      ? activeDocKey
      : (share?.selectedId ?? null);
  const shareMarked = marked.filter((id) => share?.entries.some((entry) => entry.id === id));
  const timelineId = shareMarked.length > 1 ? null : (shareMarked[0] ?? shareSelected);
  const timelineFile =
    share?.entries.find((entry) => entry.id === timelineId && entry.kind === 'file') ?? null;
  const reviewedPath = reviewedProjectPath(activeTab, changesProjectId);
  const projectTimelineKey = changesProjectId ? (activeDocKey ?? reviewedPath ?? selected) : null;
  const projectTimelineEntry = entries.find((entry) => entry.id === projectTimelineKey);
  const projectTimelinePath =
    projectTimelineEntry?.kind === 'file'
      ? (projectTimelineEntry.path ?? null)
      : projectTimelineEntry === undefined && projectTimelineKey && root?.path
        ? withinDirectory(root.path, projectTimelineKey)
        : null;
  const [draggingEntry, setDraggingEntry] = useState(false);

  const drawerRef = (drawer: HTMLElement | null) => {
    if (!drawer || !narrow || !visible) return;
    drawer.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') useMobileDrawer.getState().setDrawer(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  };

  const expand = (id: string, open: boolean) => useTreeState.getState().expand(id, open);
  const container = () => share?.rootId ?? currentContainerOf(selected ?? activeDocKey, rootId);

  const selectEntry = (id: string) => {
    const item = useWorkspaceStore.getState().workspace.entries.find((entry) => entry.id === id);
    if (!item) {
      if (parseRemoteNodeId(id)) onOpenDocument(id);
      return;
    }
    if (item.kind === 'folder' || item.kind === 'project') {
      useTreeState.getState().select(id);
      expand(id, !expanded.includes(id));
    } else onOpenDocument(id);
  };

  const openToSide = (key: string) => {
    const item = useWorkspaceStore.getState().workspace.entries.find((entry) => entry.id === key);
    if (item?.kind === 'folder' || item?.kind === 'project') selectEntry(key);
    else onOpenToSide(key);
  };

  const keepDocument = (key: string) =>
    void useAppNavigation.getState().openDocument(key, { keep: true });

  const openProject = (id: string) => void useAppNavigation.getState().openProject(id);

  const move = (dragIds: string[], targetId: string | null) =>
    moveEntries(dragIds, targetId, rootId, host, (target) => {
      if (target) expand(target, true);
    });
  const importDropped = (files: File[], targetId: string | null) =>
    importDroppedFiles(files, targetId, fileRoot, (target) => {
      if (target) expand(target, true);
    });
  const importDroppedAnywhere = (files: File[], targetId: string | null) => {
    const remote = targetId ? parseRemoteNodeId(targetId) : null;
    const projectId = remote?.projectId ?? (remoteRoot ? rootId : null);
    const directory = remote?.path ?? (remoteRoot ? root?.path : null);
    if (!projectId || !directory) return importDropped(files, targetId);
    if (targetId) expand(targetId, true);
    void runEntryWork(async () => {
      await remotesClient.uploadFiles({ projectId, directory, paths: localPathsOf(files) });
    });
  };
  const [portsForProject, setPortsForProject] = useState<string | null>(null);
  const remoteAction = (action: 'download' | 'open' | 'upload', id: string) => {
    const remote = parseRemoteNodeId(id);
    if (!remote) return;
    void runEntryWork(async () => {
      if (action === 'download') await remotesClient.downloadFile(remote);
      else if (action === 'open') await remotesClient.openFile(remote);
      else
        await remotesClient.uploadFiles({
          projectId: remote.projectId,
          directory: remote.path,
          paths: null,
        });
    });
  };
  const startCreate = (kind: 'file' | 'folder', parentId: string | null) => {
    const target = parentId ?? rootId;
    const chain = target ? ancestorChainOf(entries, target) : [];
    useTreeState.setState((s) => ({ expanded: [...new Set([...s.expanded, ...chain])] }));
    useTreeState.getState().startCreate({ kind, parentId: target });
  };
  const afterMenuClose = useAfterMenuClose();
  const pending: ExplorerPending | null = pendingCreate && {
    ...pendingCreate,
    onCancel: () => useTreeState.getState().cancelCreate(),
    onSubmit: async (name) => {
      try {
        const created = await workspaceClient.create({
          name,
          parentId: pendingCreate.parentId,
          kind: pendingCreate.kind,
        });
        useTreeState.getState().cancelCreate();
        await useWorkspaceStore.getState().refresh();
        onCreated(created);
        return null;
      } catch (cause) {
        return errorMessage(cause);
      }
    },
  };

  const treeAction = (action: EntryAction, id: string | null) => {
    if (action === 'note') startCreate('file', id);
    else if (action === 'folder') startCreate('folder', id);
    else if (action === 'import') importFromDialog(id);
    else if (action === 'promote' && id)
      promoteEntry(id, host, (pid) => void useAppNavigation.getState().openProject(pid));
    else onAction(action, id);
  };
  const batchAction = (action: 'move' | 'remove', ids: string[]) => {
    useEntryDialog.getState().open({
      action,
      id: null,
      ids,
      initialTarget:
        action === 'move'
          ? (currentContainerOf(selected ?? activeDocKey, rootId) ?? '')
          : undefined,
    });
  };

  const effectiveWidth = explorerWidth(width, viewportWidth);
  const wrapHeaderActions = !narrow && changesProjectId !== null && effectiveWidth < 220;
  const filterLabel = share
    ? t('shell.filter_attachments_and_files')
    : t('shell.filter_synced_content');

  return (
    <>
      {narrow && visible && !draggingEntry && (
        <div
          aria-hidden="true"
          className={cn(overlayFade, 'absolute inset-0 z-nav bg-scrim')}
          onMouseDown={() => useMobileDrawer.getState().setDrawer(null)}
        />
      )}
      <aside
        ref={drawerRef}
        aria-label={t('shell.workbench_explorer')}
        inert={!visible}
        tabIndex={-1}
        className={cn(
          'workbench-explorer min-h-0 shrink-0 flex-col overflow-hidden bg-page',
          narrow &&
            'absolute inset-y-app-inset left-app-inset z-drawer w-sidebar max-w-sheet rounded-panel glass-thick animate-drawer-left',
          narrow && !visible ? 'hidden' : 'flex',
          !narrow && !visible && 'w-0',
        )}
        style={narrow || !visible ? undefined : { width: effectiveWidth }}
        onDragStart={(event) => {
          if (narrow && event.dataTransfer.types.includes(explorerDragType)) setDraggingEntry(true);
        }}
        onDragEnd={() => setDraggingEntry(false)}
      >
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            !narrow && !visible && 'pointer-events-none opacity-0',
          )}
          style={narrow ? undefined : { width: effectiveWidth }}
        >
          <PanelHeader className={cn('pl-4', wrapHeaderActions && 'flex-wrap')} variant="plain">
            <h2 className="flex min-w-0">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex min-h-control-xs min-w-0 items-center text-left text-ui-title-3 text-ink"
                    onClick={() => useTreeState.getState().select(rootId)}
                    title={remoteRoot ? undefined : title}
                    type="button"
                  >
                    <span className="truncate">{title}</span>
                  </button>
                </TooltipTrigger>
                {remoteRoot && root && (
                  <TooltipContent className="px-2.5 py-2" side="bottom">
                    <RemoteConnectionTip
                      activity={activity[root.id]}
                      connection={connections[root.remoteId!]}
                      project={root}
                    />
                  </TooltipContent>
                )}
              </Tooltip>
            </h2>
            {changesProjectId && (
              <SegmentedControl
                aria-label={t('shell.project_sidebar_content')}
                className="ml-2.5 shrink-0"
                compact
                icons={{ files: FolderIcon, changes: ShareIcon }}
                labels={{ files: t('shell.files'), changes: t('shell.changes') }}
                onChange={setMode}
                options={['files', 'changes']}
                value={mode}
              />
            )}
            <div
              className={cn(
                'ml-auto flex shrink-0 items-center gap-0.5',
                wrapHeaderActions && 'basis-full justify-end pb-1',
              )}
            >
              {!showChanges && remoteRoot && rootId && (
                <>
                  <Button
                    aria-label={t('shell.remote_ports')}
                    className="hover:bg-hover-strong"
                    onClick={() => setPortsForProject(rootId)}
                    size="icon-xs"
                    title={t('shell.remote_ports')}
                    variant="ghost"
                  >
                    <Globe />
                  </Button>
                  <Button
                    aria-label={t('shell.upload_local_files')}
                    className="hover:bg-hover-strong"
                    onClick={() => {
                      const directory = root?.path;
                      if (!directory) return;
                      void runEntryWork(async () => {
                        await remotesClient.uploadFiles({
                          projectId: rootId,
                          directory,
                          paths: null,
                        });
                      });
                    }}
                    size="icon-xs"
                    title={t('shell.upload_local_files_to')}
                    variant="ghost"
                  >
                    <Upload />
                  </Button>
                </>
              )}
              {!showChanges && (
                <Button
                  aria-label={t('shell.collapse_all')}
                  className="hover:bg-hover-strong"
                  onClick={() => useTreeState.getState().collapseAll()}
                  size="icon-xs"
                  title={t('shell.collapse_all')}
                  variant="ghost"
                >
                  <ChevronsDownUp />
                </Button>
              )}
              <IconButton
                aria-controls="workspace-explorer"
                aria-expanded={visible}
                aria-label={visible ? t('shell.collapse_folder') : t('shell.expand_folder')}
                onClick={() => setExplorerVisible(false)}
                title={visible ? t('shell.collapse_folder') : t('shell.expand_folder')}
              >
                <SidebarIcon />
              </IconButton>
            </div>
          </PanelHeader>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="workspace-explorer">
            {showChanges && visible && (
              <ProjectChanges
                activeFile={activeDocKey}
                activeTab={activeTab}
                key={changesProjectId}
                onOpen={(tabId) => {
                  openTarget(tabId);
                  if (narrow) useMobileDrawer.getState().setDrawer(null);
                }}
                onOpenFile={(path) => {
                  onOpenDocument(path);
                  if (narrow) useMobileDrawer.getState().setDrawer(null);
                }}
                projectId={changesProjectId}
              />
            )}

            <div className="flex min-h-0 flex-1 flex-col" hidden={showChanges}>
              <SearchInput
                aria-label={filterLabel}
                className="mx-2 mb-3"
                onChange={(e) => useTreeState.getState().setQuery(e.target.value)}
                placeholder={t('shell.text', { label: filterLabel })}
                value={query}
              />
              <div
                className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
                data-slot="workbench-explorer-content"
              >
                {sessionId && share && visible && (
                  <SessionAttachments
                    key={sessionId}
                    directory={chatUploadsPath(storageDirectory, sessionId)}
                    onActivate={keepDocument}
                    onAddedToChat={() => {
                      const layout = useWorkbenchLayout.getState();
                      if (layout.owner?.kind !== 'session' || layout.owner.id !== sessionId) return;
                      const tab = `chat:${sessionId}` as const;
                      if (
                        layout.maximized &&
                        !findGroup(layout.root, layout.maximized)?.tabs.includes(tab)
                      )
                        layout.setMaximized(null);
                      openTarget(tab);
                      if (narrow) useMobileDrawer.getState().setDrawer(null);
                    }}
                    onOpenToSide={(key) => {
                      onOpenToSide(key);
                      if (narrow) useMobileDrawer.getState().setDrawer(null);
                    }}
                    onSelect={(key) => {
                      onOpenDocument(key);
                      if (narrow) useMobileDrawer.getState().setDrawer(null);
                    }}
                    query={query}
                    selected={activeDocKey}
                    sessionId={sessionId}
                  />
                )}
                <SidebarSection
                  className={cn(
                    'flex-1',
                    sessionId && share && 'mt-5',
                    !share && '[&_[role=tree]]:pt-0',
                    draggingFiles && 'bg-accent-tint',
                  )}
                  headerClassName={cn('mx-1', !share && 'min-h-6 pb-0')}
                  title={t('shell.files')}
                  action={
                    <>
                      {root?.kind === 'project' && window.nisyro && (
                        <>
                          <IconButton
                            size="sm"
                            aria-label={t('shell.open_project_terminal')}
                            title={t('shell.open_project_terminal')}
                            onClick={() => useAppNavigation.getState().openTerminal(root.id)}
                          >
                            <CommandLineIcon />
                          </IconButton>
                          <ProjectOpenMenu project={root} />
                        </>
                      )}
                      {!remoteRoot && hasFiles && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <IconButton
                              size="sm"
                              aria-label={t('shell.new')}
                              title={t('shell.new')}
                            >
                              <Plus />
                            </IconButton>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}
                          >
                            <DropdownMenuItem
                              onSelect={() => {
                                const parentId = container();
                                afterMenuClose.defer(() => startCreate('file', parentId));
                              }}
                            >
                              <FilePlus2 />
                              {t('shell.new_file')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                const parentId = container();
                                afterMenuClose.defer(() => startCreate('folder', parentId));
                              }}
                            >
                              <FolderPlus />
                              {t('shell.new_folder')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => importFromDialog(container())}>
                              <FileInput />
                              {t('shell.import_local_files')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </>
                  }
                  onClick={(event) => {
                    if (event.target === event.currentTarget)
                      useTreeState.getState().select(rootId);
                  }}
                  onDoubleClick={(event) => {
                    if (remoteRoot) return;
                    if (event.target === event.currentTarget) startCreate('file', container());
                  }}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes('Files')) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'copy';
                      setDraggingFiles(true);
                      return;
                    }
                    if (event.target !== event.currentTarget) return;
                    if (!event.dataTransfer.types.includes('application/x-nisyro-entry')) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      setDraggingFiles(false);
                  }}
                  onDrop={(event) => {
                    setDraggingFiles(false);
                    if (event.dataTransfer.types.includes('Files')) {
                      if (event.defaultPrevented) return;
                      event.preventDefault();
                      event.stopPropagation();
                      importDroppedAnywhere(Array.from(event.dataTransfer.files), null);
                      return;
                    }
                    if (event.target !== event.currentTarget) return;
                    event.preventDefault();
                    const drag = draggedEntryIds(event.dataTransfer);
                    if (drag.length) move(drag, null);
                  }}
                >
                  {visible && !remoteRoot && !hasFiles && !pending && (
                    <div className="px-1">
                      <SidebarCreateButton
                        aria-label={t('shell.new_file')}
                        className={cn('min-h-0 touch:min-h-0', share ? 'h-row-compact' : 'h-7')}
                        onClick={() => startCreate('file', fileRoot)}
                      >
                        {t('shell.new_file')}
                      </SidebarCreateButton>
                    </div>
                  )}
                  {visible && (
                    <ProjectFileTree
                      comfortable={share !== null}
                      canDrop={(dragId, targetId) => !isDescendant(entries, targetId, dragId)}
                      entries={share ? share.entries : entries}
                      expanded={
                        share ? [...new Set([...expanded, ...share.expandedIds])] : expanded
                      }
                      pending={pending}
                      onAction={treeAction}
                      onBatchAction={batchAction}
                      onExpand={expand}
                      onImportFiles={share || rootId ? importDroppedAnywhere : undefined}
                      onMove={remoteRoot ? undefined : move}
                      onOpenProject={openProject}
                      onOpenTerminal={
                        projectId && !remoteRoot && !share
                          ? (cwd) =>
                              void runEntryWork(async () => {
                                await useTerminalStore.getState().create(projectId, cwd);
                                useAppNavigation.getState().openTerminal(projectId);
                              })
                          : undefined
                      }
                      onOpenToSide={openToSide}
                      onActivate={keepDocument}
                      onRemoteAction={remoteAction}
                      onSelect={selectEntry}
                      query={query}
                      rootId={share ? share.rootId : rootId}
                      onMarkedChange={share ? setMarked : undefined}
                      selected={share ? shareSelected : activeDocKey || selected}
                    />
                  )}
                </SidebarSection>
              </div>
              {share && (
                <FileTimeline
                  activeTab={activeTab}
                  onOpen={(tabId) => {
                    openTarget(tabId);
                    if (narrow) useMobileDrawer.getState().setDrawer(null);
                  }}
                  selectedPath={timelineFile ? (timelineFile.path ?? timelineFile.id) : null}
                />
              )}
              {changesProjectId && (
                <ProjectTimeline
                  activeTab={activeTab}
                  key={changesProjectId}
                  onOpen={(tabId) => {
                    openTarget(tabId);
                    if (narrow) useMobileDrawer.getState().setDrawer(null);
                  }}
                  projectId={changesProjectId}
                  selectedPath={projectTimelinePath}
                />
              )}
            </div>
          </div>
        </div>
      </aside>
      <Resizer
        className={cn('bg-transparent', !visible && 'hidden')}
        label={t('shell.resize_explorer')}
        max={SIDEBAR_MAX_WIDTH}
        min={SIDEBAR_MIN_WIDTH}
        onChange={onChange}

        value={width}
      />
      {portsForProject !== null && (
        <RemotePortsDialog
          onClose={() => setPortsForProject(null)}
          open
          projectId={portsForProject}
        />
      )}
    </>
  );
}
