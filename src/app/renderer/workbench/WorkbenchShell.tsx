import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  type WorkspaceEntry,
  decodeAssetPath,
  isRelativeAssetPath,
  noteAssetUrl,
  type ResourceRef,
} from '../../../modules/workspace/contract';
import type { TabId, WorkbenchOwner } from '../../../core/protocol/workbench';
import { parseRemoteNodeId, remoteAssetUrl } from '../../../modules/remotes/contract';
import {
  appendChatComment,
  useChatDrafts,
  ChatTabSourceProvider,
  type ChatTabSource,
  type ReferenceEntry,
  type ReferenceSource,
  useSessions,
  referenceEntryCandidates,
} from '../../../modules/chat/view';
import { SiteCard, useSiteLinks } from '../../../modules/deploy/view';
import {
  DocumentHostProvider,
  useDocumentDrafts,
  type DocumentHost,
} from '../../../modules/document/view';
import {
  documentClient,
  documentTabId,
  parseDocumentTabId,
  readDocument,
  type LoadedDocument,
} from '../../../modules/document/view';
import { LibraryPickerDialog } from '../../../modules/library/view';
import { ReviewHostProvider } from '../../../modules/review/view';
import { closeTabEverywhere, emptyProjectId, useWorkbenchLayout } from './layout-store';
import { useShortcuts } from '../shell/shortcuts';
import { walkGroups } from './layout-schema';
import { purgeRemovedEntries } from './removed-cleanup';
import { chatSharePath, chatUploadsPath } from './share-library';
import { Workbench } from './Workbench';
import { EntryDialogs, useEntryDialog, type EntryAction } from '../../../modules/workspace/view';
import { ancestorChainOf, useTreeState } from '../navigation/store';
import { useLocalReferences, useRemoteReferences } from '../navigation/remote-references';
import { ownerOf, useNavigationStore } from '../navigation/view';
import { showToast } from '../../../ui/Toast';
import { currentContainerOf, WorkbenchExplorer } from './WorkbenchExplorer';
import { NewRemoteProjectDialog } from '../workspace/remote/NewRemoteProjectDialog';
import { openTarget } from './open-target';
import { ErrorText } from '../../../ui/Alert';
import { cn } from '../../../ui/cn';
import { useExplorerVisible } from './ExplorerState';
import { opensInApp } from '../../views';
import { storageJoin, workspaceClient, useWorkspaceStore } from '../../../modules/workspace/view';
import { errorMessage } from '../../../core/protocol/contract';
import { DocumentChat } from './DocumentChat';
import { t } from '../../../core/protocol/i18n';

function tabDocumentKey(tabId: TabId | null): string | null {
  if (!tabId) return null;
  if (tabId.startsWith('document:')) return tabId.slice('document:'.length);
  return null;
}

function newChatForOwner() {
  const { owner } = useWorkbenchLayout.getState();
  void useNavigationStore.getState().newChat(owner?.kind === 'project' ? owner.id : null);
}

function NewChatLanding({ projectId }: { projectId: string | null }) {
  const { error } = useQuery({
    queryKey: ['chat', 'landing', projectId],
    queryFn: () =>
      useNavigationStore
        .getState()
        .settleLanding(projectId)
        .then(() => null),
    enabled: Boolean(window.nisyro),
    staleTime: projectId === null ? Infinity : 0,
    gcTime: 0,
    retry: false,
  });
  return (
    <div
      className="flex flex-1 items-center justify-center p-6 text-ui-body text-ink-2"
      role="status"
    >
      {error ? errorMessage(error) : t('shell.opening_chat')}
    </div>
  );
}

function useReferenceEntries(
  sessionId: string | null,
  projectId: string | null,
  cwd: string | null,
) {
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const remote = entries.find((item) => item.id === projectId)?.remoteId;
  const remoteEntries = useRemoteReferences(remote ? projectId : null);
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const chat = projectId === null && sessionId && directory ? { directory, sessionId } : null;
  const root = chat
    ? chatSharePath(chat.directory, chat.sessionId)
    : projectId === null
      ? null
      : cwd;
  const privacy = chat && storageJoin(chat.directory, 'chat-sessions', chat.sessionId);
  const localFiles = useLocalReferences(remote ? null : root);
  const uploads = useLocalReferences(chat && chatUploadsPath(chat.directory, chat.sessionId));
  return [
    ...referenceEntryCandidates(
      [...new Map([...entries, ...localFiles].map((item) => [item.id, item])).values()],
      root,
      projectId,
      remote,
      remoteEntries,
    ),
    ...referenceEntryCandidates(uploads, privacy, null, null, []),
  ];
}

function ReferenceEntries({
  sessionId,
  projectId,
  cwd,
  children,
}: {
  sessionId: string | null;
  projectId: string | null;
  cwd: string | null;
  children: (entries: ReferenceEntry[]) => ReactNode;
}) {
  return children(useReferenceEntries(sessionId, projectId, cwd));
}

export const referenceSource: ReferenceSource = {
  Entries: ReferenceEntries,
  flushReference: async (key) => {
    if (!(await useDocumentDrafts.getState().save(key)))
      throw new Error(t('shell.the_referenced_note_hasn'));
  },
};

export const documentHost: DocumentHost = {
  resolveImage: (entryId: string, src: string) => {
    if (!isRelativeAssetPath(src)) return src;
    const remote = parseRemoteNodeId(entryId);
    if (!remote) return noteAssetUrl(entryId, decodeAssetPath(src));
    const root =
      useWorkspaceStore.getState().workspace.entries.find((e) => e.id === remote.projectId)?.path ??
      '/';
    return remoteAssetUrl(remote.projectId, root, remote.path, src);
  },
  acquire: (key, force, initialContent) =>
    useDocumentDrafts.getState().acquire(key, force, initialContent),
  release: (key) => useDocumentDrafts.getState().release(key),
  edit: (key, value, undoRedo) => {
    useWorkbenchLayout.getState().keepTab(`document:${key}`);
    useDocumentDrafts.getState().edit(key, value, undoRedo);
  },
  save: (key) => useDocumentDrafts.getState().save(key),
  readHtmlAsset: (documentId, path) => documentClient.readHtmlAsset({ documentId, path }),
  loadDocument: async (tabKey: TabId): Promise<LoadedDocument> => {
    const target = parseDocumentTabId(tabKey);
    if (!target) throw new Error(t('shell.invalid_document_tab'));
    if (!window.nisyro) throw new Error(t('shell.file_preview_is_only'));
    const { content, entry, watchesDisk } = await readDocument(
      target,
      useWorkspaceStore.getState().workspace.entries,
    );
    const officeRef: ResourceRef | undefined =
      content.format === 'pptx' && entry?.kind === 'file'
        ? { type: 'workspace', id: entry.id }
        : undefined;
    return { content, officeRef, watchesDisk };
  },
  openLink: (url) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  navigate: (target) => useNavigationStore.getState().navigate(target),
  quoteToChat: appendChatComment,
  Chat: DocumentChat,
  onExported: () => {
    void useWorkspaceStore
      .getState()
      .refresh()
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_refresh_folder'),
          description: errorMessage(cause),
        }),
      );
  },
};

export function WorkbenchShell() {
  const ownerKind = useNavigationStore((s) => ownerOf(s)?.kind ?? null);
  const ownerId = useNavigationStore((s) => ownerOf(s)?.id ?? null);
  const owner: WorkbenchOwner | null =
    ownerKind && ownerId ? { kind: ownerKind, id: ownerId } : null;
  const projectId = owner?.kind === 'project' ? owner.id : null;
  const emptyProject = useWorkbenchLayout(emptyProjectId);
  const sessionId = owner?.kind === 'session' ? owner.id : null;
  const directory = useWorkspaceStore((s) => s.workspace.directory);
  const useSurface = useExplorerVisible() && owner !== null;
  const loaded = useWorkspaceStore((s) => s.loaded);
  const bindings = useShortcuts((s) => s.bindings);
  const workspaceError = useWorkspaceStore((s) => s.error);
  useWorkspaceStore((s) => s.workspace.entries);
  useSessions((s) => s.lists);
  const dialog = useEntryDialog((s) => s.request);

  const activeTab = useWorkbenchLayout((s) => {
    const group = walkGroups(s.root).find((node) => node.id === s.focus);
    return group?.active ?? null;
  });
  const activeDocKey = tabDocumentKey(activeTab);
  const rootId = useWorkspaceStore((s) =>
    s.workspace.entries.some((entry) => entry.id === projectId) ? projectId : null,
  );

  const noteContainer = () =>
    sessionId && directory
      ? chatSharePath(directory, sessionId)
      : currentContainerOf(useTreeState.getState().selected ?? activeDocKey, rootId);

  const openDialog = (action: EntryAction, id: string | null, text?: string) =>
    useEntryDialog.getState().open({
      action,
      id,
      text,
      initialTarget:
        action === 'move'
          ? (currentContainerOf(useTreeState.getState().selected ?? activeDocKey, rootId) ?? '')
          : undefined,
    });

  const onCreated = async (entry: WorkspaceEntry) => {
    if (entry.kind === 'project') return;
    if (window.nisyro && entry.path) {
      try {
        useWorkspaceStore
          .getState()
          .rememberEntries(await workspaceClient.localAncestors(entry.id));
      } catch (error) {
        useWorkspaceStore.getState().setError(error);
      }
    }
    if (entry.kind === 'file' || entry.kind === 'folder')
      useTreeState
        .getState()
        .reveal(ancestorChainOf(useWorkspaceStore.getState().workspace.entries, entry.id));
    if (entry.kind === 'file') useWorkbenchLayout.getState().openTab(documentTabId(entry.id));
    else if (entry.parentId) useTreeState.getState().expand(entry.parentId, true);
  };

  const onRemoved = (liveIds: Set<string>) => purgeRemovedEntries(liveIds);

  const initializeLayout = (element: HTMLDivElement | null) => {
    if (element && loaded && owner) void useWorkbenchLayout.getState().init(owner);
  };

  const openWorkbenchTarget = (tab: TabId, options?: { aside?: boolean }) =>
    openTarget(tab, { aside: options?.aside || sessionId !== null });

  const chatSource: ChatTabSource = {
    referenceSource,
    LibraryPicker: LibraryPickerDialog,
    SiteCard,
    siteLinks: useSiteLinks(),
    navigate: (target) => useNavigationStore.getState().navigate(target),
    onCreateProject: () => useNavigationStore.getState().newProject(),
    workbench: {
      open: openWorkbenchTarget,
      openDocument: (key, options) =>
        options?.aside || sessionId !== null
          ? openWorkbenchTarget(documentTabId(key), { aside: true })
          : void useNavigationStore.getState().openDocument(key),
      close: closeTabEverywhere,
    },
    opensLink: opensInApp,
    openReplyFile: (key, sessionId, projectId) =>
      void useNavigationStore.getState().openReplyFile(key, sessionId, projectId),
    onSaveNote: (text) => openDialog('note', noteContainer(), text),
  };

  const host: DocumentHost = {
    ...documentHost,
    saveAsNewNote: (entryId, value) => openDialog('note', noteContainer(), value),
  };

  if (owner && !loaded && workspaceError === null && window.nisyro)
    return <div className="min-h-0 flex-1 bg-page" />;

  return (
    <ChatTabSourceProvider source={chatSource}>
      <ReviewHostProvider
        host={{
          ...chatSource.workbench,
          addToChat: async (project, text) => {
            const id =
              project === projectId && activeTab?.startsWith('chat:')
                ? activeTab.slice(5)
                : await useNavigationStore.getState().newChat(project);
            if (!id) return;
            const { drafts, update } = useChatDrafts.getState();
            const prompt = drafts[id]?.prompt;
            update(id, { prompt: prompt ? `${prompt}\n${text}` : text });
          },
        }}
      >
        <DocumentHostProvider host={host}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" ref={initializeLayout}>
            {workspaceError && (
              <ErrorText size="sm" className="px-4 py-2">
                {workspaceError}
              </ErrorText>
            )}
            <div
              data-prompt-menu-boundary=""
              data-workbench-surface={useSurface ? 'surface' : 'page'}
              className={cn(
                'relative isolate flex min-h-0 flex-1 bg-page before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-surface',
                useSurface ? 'before:opacity-100' : 'before:opacity-0',
              )}
            >
              {owner ? (
                <>
                  <WorkbenchExplorer
                    key={`${owner.kind}:${owner.id}`}
                    activeDocKey={activeDocKey}
                    activeTab={activeTab}
                    onAction={openDialog}
                    onCreated={(entry) => void onCreated(entry)}
                    onOpenDocument={(key) => void useNavigationStore.getState().openDocument(key)}
                    onOpenToSide={(key) => openTarget(documentTabId(key), { aside: true })}
                    projectId={projectId}
                    sessionId={sessionId}
                  />
                  {projectId !== null && projectId === emptyProject ? (
                    <NewChatLanding projectId={projectId} />
                  ) : (
                    <Workbench bindings={bindings} onNewChat={newChatForOwner} />
                  )}
                </>
              ) : (
                <NewChatLanding projectId={null} />
              )}
            </div>
            <EntryDialogs
              onClose={() => useEntryDialog.getState().close()}
              onCreated={(entry) => void onCreated(entry)}
              onOpenProject={(id) => void useNavigationStore.getState().openProject(id)}
              onRemoved={onRemoved}
              remoteProjectDialog={NewRemoteProjectDialog}
              request={dialog}
            />
          </div>
        </DocumentHostProvider>
      </ReviewHostProvider>
    </ChatTabSourceProvider>
  );
}
