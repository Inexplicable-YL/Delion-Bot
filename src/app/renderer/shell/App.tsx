import { useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { AppShell } from './AppShell';
import { ErrorBoundary } from './ErrorBoundary';
import { OnboardingFlow, isSmokeTest, readOnboardingState } from '../../../modules/onboarding/view';
import { SettingsPage } from '../settings';
import { ReleaseNotesDialog, UpdatePrompt } from '../../../modules/update/view';
import { GlobalSearchDialog } from '../../../modules/search/view';
import type { ChatSessionSummary } from '../../../core/protocol/agent';
import type { SearchHit } from '../../../modules/search/contract';
import type { NavTarget, PageDrawer } from '../../module';
import { noticeKinds, pageOf, views } from '../../views';
import type { NavSessionSummary } from '../navigation/ProjectSessionNav';
import { chatClient, onAgentEvent, updateSession, useSessions } from '../../../modules/chat/view';
import { closeTabEverywhere, useWorkbenchLayout } from '../workbench/layout-store';
import { walkGroups } from '../workbench/layout-schema';
import {
  WorkspaceHostProvider,
  importFromDialog,
  type WorkspaceHost,
} from '../../../modules/workspace/view';
import { relocateWorkspacePath } from '../../../modules/workspace/contract';
import { useDocumentDrafts } from '../../../modules/document/view';
import { useWorkspaceStore } from '../../../modules/workspace/view';
import { useTreeState } from '../navigation/store';
import { showToast } from '../../../ui/Toast';
import { useNavigationStore } from '../navigation/view';
import { RestoreDialog } from '../navigation/RestoreDialog';
import { useMobileDrawer } from './mobile-drawer';
import { NotificationPopups, useNotificationCounts } from '../../../modules/notifications/view';
import { useAppearance } from './theme';
import { WorkbenchShell } from '../workbench/WorkbenchShell';
import { chatSharePath } from '../workbench/share-library';
import { LibraryDocument } from '../workbench/LibraryDocument';
import { LibraryPage, type LibraryHost } from '../../../modules/library/view';
import { errorMessage } from '../../../core/protocol/contract';
import { useAppLocale } from '../i18n';
import { t } from '../../../core/protocol/i18n';

function useSessionNavData(): {
  sessionsByProject: Record<string, NavSessionSummary[]>;
  generalSessions: NavSessionSummary[];
} {
  const lists = useSessions((state) => state.lists);
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const projects = entries.filter((entry) => entry.kind === 'project');
  const projectIds = projects.map((project) => project.id);
  useQueries({
    queries: [null, ...projectIds].map((id) => ({
      queryKey: ['chat', 'session-list', id],
      queryFn: () =>
        useSessions
          .getState()
          .refresh(id)
          .then(() => null),
      staleTime: Infinity,
    })),
  });
  const toSummaries = (list: ChatSessionSummary[]): NavSessionSummary[] =>
    list.map((session) => ({
      id: session.id,
      title: session.title,
      updatedAt: session.updatedAt,
      createdAt: session.createdAt,
      pinned: session.pinned,
    }));
  const sessionsByProject: Record<string, NavSessionSummary[]> = {};
  for (const project of projects)
    sessionsByProject[project.id] = toSummaries(lists[project.id] ?? []);
  return { sessionsByProject, generalSessions: toSummaries(lists.general ?? []) };
}

function ModulePage({ target, drawer }: { target: NavTarget; drawer: PageDrawer | null }) {
  const Page = pageOf(target.page)!.component;
  const navigate = useNavigationStore((state) => state.navigate);
  return <Page drawer={drawer} navigate={navigate} target={target} />;
}

function prewarmAgentAfterPaint(element: HTMLDivElement | null) {
  const desktop = window.nisyro;
  if (!element || !desktop) return;
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      desktop.window.contentReady();
    });
  });
  return () => cancelAnimationFrame(frame);
}

export function connectAppEvents() {
  onAgentEvent('session-update', ({ sessionId, chat }) => {
    if (chat.running) return;
    const store = useWorkspaceStore.getState();
    void store.refresh().catch(console.error);
    for (const [id, draft] of Object.entries(useDocumentDrafts.getState().drafts)) {
      if (draft.text === draft.saved)
        void useDocumentDrafts.getState().acquire(id, true).catch(console.error);
    }
    const lists = useSessions.getState().lists;
    for (const [pool, list] of Object.entries(lists)) {
      if (list.some((session) => session.id === sessionId)) {
        void useSessions
          .getState()
          .refresh(pool === 'general' ? null : pool)
          .catch(() => {});
        break;
      }
    }
  });

  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (
      Object.values(useDocumentDrafts.getState().drafts).some((draft) => draft.text !== draft.saved)
    )
      event.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);
  window.nisyro?.window.onTrayAction((action) => {
    const navigation = useNavigationStore.getState();
    if (action === 'new-chat') void navigation.newChat(null);
    else if (action === 'new-project') navigation.newProject();
    else if (action === 'open-settings') navigation.navigate('settings');
  });
}

export default function App() {
  const locale = useAppLocale();
  return <AppContent key={locale} />;
}

function AppContent() {
  const workspaceHost: WorkspaceHost = {
    saveEditedFiles: async (path) => {
      const { drafts, save } = useDocumentDrafts.getState();
      for (const key of Object.keys(drafts)) {
        if (key !== path && relocateWorkspacePath(key, path, '') === key) continue;
        if (!(await save(key))) return false;
      }
      return true;
    },
    relocatePaths: (from, to) => {
      useDocumentDrafts.getState().relocatePaths(from, to);
      useWorkbenchLayout.getState().relocatePaths(from, to);
      const tree = useTreeState.getState();
      useTreeState.setState({
        selected: tree.selected ? relocateWorkspacePath(tree.selected, from, to) : null,
        expanded: tree.expanded.map((path) => relocateWorkspacePath(path, from, to)),
      });
    },
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerSlot, setDrawerSlot] = useState<HTMLElement | null>(null);
  const mobileDrawer = useMobileDrawer((state) => state.drawer);
  const setMobileDrawer = useMobileDrawer((state) => state.setDrawer);
  const onboarding = useQuery({
    queryKey: ['onboarding'],
    queryFn: readOnboardingState,
    enabled: !isSmokeTest,
  });
  const [wizardFinished, setWizardFinished] = useState(false);
  const appVisible = isSmokeTest || wizardFinished || onboarding.data?.completed === true;

  const view = useNavigationStore((state) => state.view);
  const projectId = useNavigationStore((state) => state.projectId);
  const sessionId = useNavigationStore((state) => state.sessionId);
  const canBack = useNavigationStore((state) => state.backStack.length > 0);
  const canForward = useNavigationStore((state) => state.forwardStack.length > 0);
  const target = useNavigationStore((state) => state.target);

  const { theme, zoom, fontSize, changeTheme, changeZoom, changeFontSize } = useAppearance();
  const notifications = useNotificationCounts();
  const { sessionsByProject, generalSessions } = useSessionNavData();
  const workbenchSessionId = useWorkbenchLayout((state) => {
    const group = walkGroups(state.root).find((node) => node.id === state.focus);
    const active = group?.active;
    return active?.startsWith('chat:') ? active.slice('chat:'.length) : null;
  });
  const activeSessionId =
    view === 'chat' ? sessionId : view === 'workbench' ? workbenchSessionId : null;

  const openSearch = () => {
    setMobileDrawer(null);
    setSearchOpen(true);
  };

  const importFiles = () => {
    const { directory } = useWorkspaceStore.getState().workspace;
    if (view === 'workbench' && projectId) importFromDialog(projectId);
    else if (view === 'chat' && sessionId && directory)
      importFromDialog(chatSharePath(directory, sessionId));
  };

  const libraryHost: LibraryHost = {
    File: LibraryDocument,
    openSite: (siteId) => void useNavigationStore.getState().navigate({ page: 'sites', siteId }),
    openChat: (sessionId) => void useNavigationStore.getState().openChat(sessionId, null),
  };

  const openSearchResult = (result: SearchHit) => {
    const navigation = useNavigationStore.getState();
    const { target } = result;
    if (result.archived && target.page === 'chat' && target.sessionId)
      navigation.requestChatRestore(target.sessionId, target.projectId, result.title);
    else navigation.navigate(target);
  };

  return (
    <WorkspaceHostProvider host={workspaceHost}>
      {appVisible && (
        <AppShell
          canBack={canBack}
          canForward={canForward}
          mobileDrawer={mobileDrawer}
          onBack={() => void useNavigationStore.getState().goBack()}
          onForward={() => void useNavigationStore.getState().goForward()}
          onMobileDrawerChange={setMobileDrawer}
          onDrawerSlot={setDrawerSlot}
          onNavigate={(next) => void useNavigationStore.getState().navigate(next)}
          onZoomChange={(next) =>
            void changeZoom(next).catch((cause: unknown) =>
              showToast({
                variant: 'error',
                title: t('shell.couldn_t_change_zoom'),
                description: errorMessage(cause),
              }),
            )
          }
          view={view}
          zoom={zoom}
          projectId={projectId}
          onOpenProject={(id) => void useNavigationStore.getState().openProject(id)}
          onNewProject={() => void useNavigationStore.getState().newProject()}
          onImportFiles={importFiles}
          onSearch={openSearch}
          onOpenSources={() => void useNavigationStore.getState().openSources()}
          notificationCount={notifications.count}
          sessionsByProject={sessionsByProject}
          generalSessions={generalSessions}
          activeSessionId={activeSessionId}
          onDeleteSession={(sessionId) => {
            void updateSession(sessionId, { archived: true })
              .then(() => closeTabEverywhere(`chat:${sessionId}`))
              .catch((cause: unknown) =>
                showToast({
                  variant: 'error',
                  title: t('shell.couldn_t_archive'),
                  description: errorMessage(cause),
                }),
              );
          }}
          onOpenSession={(sessionId) => {
            const lists = useSessions.getState().lists;
            let owner: string | null = null;
            for (const [pool, list] of Object.entries(lists)) {
              if (list.some((session) => session.id === sessionId)) {
                owner = pool === 'general' ? null : pool;
                break;
              }
            }
            void useNavigationStore.getState().openChat(sessionId, owner);
          }}
          onNewGeneralChat={() => void useNavigationStore.getState().newChat(null)}
          onNavigateBusiness={(id) =>
            void useNavigationStore.getState().navigate({ page: id } as NavTarget)
          }
        >
          <div
            className="flex min-h-0 flex-1 animate-view-in flex-col motion-reduce:animate-none"
            key={view === 'chat' || view === 'workbench' ? 'workspace' : view}
            ref={view !== 'chat' || sessionId ? prewarmAgentAfterPaint : undefined}
          >
            <ErrorBoundary title={t('shell.view_error')}>
              {(view === 'workbench' || view === 'chat') && <WorkbenchShell />}
              {view === 'sources' && <LibraryPage host={libraryHost} />}
              {target && (
                <ModulePage
                  drawer={
                    mobileDrawer === 'page' && drawerSlot
                      ? { container: drawerSlot, close: () => setMobileDrawer(null) }
                      : null
                  }
                  target={target}
                />
              )}
              {view === 'settings' && (
                <SettingsPage
                  fontSize={fontSize}
                  onFontSizeChange={changeFontSize}
                  onThemeChange={changeTheme}
                  onZoomChange={changeZoom}
                  theme={theme}
                  zoom={zoom}
                />
              )}
            </ErrorBoundary>
          </div>
        </AppShell>
      )}
      {appVisible && (
        <GlobalSearchDialog
          open={searchOpen}
          onOpenChange={setSearchOpen}
          onSelect={openSearchResult}
        />
      )}
      {appVisible && <RestoreDialog />}
      {appVisible && (
        <NotificationPopups
          readSession={chatClient.readSessionNotices}
          activeSessionId={activeSessionId}
          inCenter={target?.page === 'notifications'}
          kinds={noticeKinds}
          activeTaskId={target?.page === 'schedule' ? target.taskId : undefined}
          navigate={useNavigationStore.getState().navigate}
        />
      )}
      {onboarding.data && !appVisible && (
        <OnboardingFlow views={views} onWizardDone={() => setWizardFinished(true)} />
      )}

      {appVisible && <UpdatePrompt />}
      {appVisible && !isSmokeTest && <ReleaseNotesDialog />}
    </WorkspaceHostProvider>
  );
}
