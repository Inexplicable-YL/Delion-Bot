import { create } from 'zustand';
import { agentClient, updateSession, useSessions } from '../../../modules/chat/view';
import type { WorkspaceChat } from '../../../core/protocol/agent';
import { emptyProjectId, isFileTab, useWorkbenchLayout } from '../workbench/layout-store';
import { openTarget } from '../workbench/open-target';
import { explorerSqueezesTabs } from '../workbench/explorer-width';
import { walkGroups } from '../workbench/layout-schema';
import { chatSharePath, chatUploadsPath } from '../workbench/share-library';
import { useEntryDialog } from '../../../modules/workspace/view';
import { NARROW_WINDOW_QUERY, useMobileDrawer } from '../shell/mobile-drawer';
import { usePreferences } from '../shell/preferences';
import type { SettingsSectionId } from '../../../modules/settings/contract';
import { hiddenWorkspaceNames } from '../../../modules/workspace/contract';
import {
  sameOwner,
  type LayoutNode,
  type TabId,
  type WorkbenchOwner,
} from '../../../core/protocol/workbench';
import { useWorkspaceStore, workspaceClient } from '../../../modules/workspace/view';
import { documentTabId } from '../../../modules/document/view/tab/tab-id';
import { showToast } from '../../../ui/Toast';
import type { NavTarget, NavTargets } from '../../module';
import { pageOf, views } from '../../views';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

export type ShellView = 'chat' | 'workbench' | 'sources' | 'settings';

export type ShellPage = Exclude<ShellView, 'chat' | 'workbench'>;

type ShellTarget = 'projects' | 'chat' | 'sources' | 'settings';

export type AppView = ShellView | Exclude<keyof NavTargets, ShellTarget>;

const projectStorageKey = 'nisyro.workspace.project';

type RestoreRequest = {
  title: string;
  restore: () => Promise<() => void>;
};

interface NavigationRoute {
  view: AppView;
  target: NavTarget | null;
  projectId: string | null;
  sessionId: string | null;
}

interface NavigationState extends NavigationRoute {
  backStack: NavigationRoute[];
  forwardStack: NavigationRoute[];
  settingsSection: SettingsSectionId;
  restoreRequest: RestoreRequest | null;
  sessionExplorers: Partial<Record<string, { collapsed?: boolean; drawerOpen?: boolean }>>;
  setSessionExplorerCollapsed(sessionId: string, collapsed: boolean): void;
  requestChatRestore(
    sessionId: string,
    projectId: string | null,
    title: string,
    open?: () => void,
  ): void;
  navigate(next: ShellPage | NavTarget): boolean;
  goBack(): boolean;
  goForward(): boolean;
  openProject(id: string): boolean;
  openSources(): boolean;
  newChat(projectId: string | null): Promise<string | null>;
  settleLanding(projectId?: string | null): Promise<void>;
  openChat(sessionId: string, projectId: string | null): boolean;
  openChatTab(sessionId: string, projectId: string): boolean;
  openDocument(key: string, options?: { keep?: boolean }): boolean;
  openReplyFile(key: string, sessionId: string, projectId: string | null): boolean;
  openTerminal(projectId: string): boolean;
  openSettings(section?: SettingsSectionId): boolean;
  newProject(): boolean;
}

const leaveViews = (proceed: () => void) =>
  views.every((view) => view.leaveGuard?.(proceed) ?? true);

function routeOf(state: NavigationRoute): NavigationRoute {
  return {
    view: state.view,
    target: state.target,
    projectId: state.projectId,
    sessionId: state.sessionId,
  };
}

export function ownerOf(route: NavigationRoute): WorkbenchOwner | null {
  if (route.view === 'chat' && route.sessionId) return { kind: 'session', id: route.sessionId };
  if (route.view === 'workbench' && route.projectId)
    return { kind: 'project', id: route.projectId };
  return null;
}

function rememberProject(id: string): void {
  try {
    localStorage.setItem(projectStorageKey, id);
  } catch {}
}

function hasTab(root: LayoutNode, tabId: TabId): boolean {
  return walkGroups(root).some((group) => group.tabs.includes(tabId));
}

async function sessionExplorerIsEmpty(sessionId: string): Promise<boolean> {
  await useWorkspaceStore.getState().load();
  const { directory } = useWorkspaceStore.getState().workspace;
  const [items, attachments] = await Promise.all([
    workspaceClient.listLocalDirectory(chatSharePath(directory, sessionId)).catch(() => []),
    workspaceClient.localReferenceFiles(chatUploadsPath(directory, sessionId)).catch(() => []),
  ]);
  return !attachments.length && items.every((item) => hiddenWorkspaceNames.has(item.name));
}

function revealOwnChat(route: NavigationRoute, afterReveal?: () => void): void {
  const owner = ownerOf(route);
  if (owner?.kind === 'session')
    useWorkbenchLayout.getState().reveal(`chat:${owner.id}`, owner, false, afterReveal);
}

function liveProject(route: NavigationRoute): boolean {
  return (
    route.view !== 'workbench' ||
    useWorkspaceStore.getState().workspace.entries.some((entry) => entry.id === route.projectId)
  );
}

function rootSessionOf(sessionId: string): string {
  const { chats } = useSessions.getState();
  let root = sessionId;
  for (let parent = chats[root]?.subagent?.parentId; parent;) {
    root = parent;
    parent = chats[root]?.subagent?.parentId;
  }
  return root;
}

async function createSession(projectId: string | null): Promise<string> {
  const chat = await agentClient['create-session']({ projectId });
  if (!chat.sessionId) throw new Error(t('shell.couldn_t_create_chat'));
  useSessions.getState().putChat(chat.sessionId, chat);
  void useSessions
    .getState()
    .refresh(projectId)
    .catch(() => {});
  return chat.sessionId;
}

function openExistingReplyFile(key: string): boolean {
  const layout = useWorkbenchLayout.getState();
  if (!layout.ready) return false;
  const { entries } = useWorkspaceStore.getState().workspace;
  const fileIdentity = (key: string) => {
    const path = entries.find((entry) => entry.id === key)?.path ?? key;
    return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
  };
  const identity = fileIdentity(key);
  const existing = walkGroups(layout.root)
    .flatMap((group) => group.tabs)
    .find((tab) => isFileTab(tab) && fileIdentity(tab.slice(tab.indexOf(':') + 1)) === identity);
  if (!existing) return false;
  layout.openTab(existing);
  if (layout.maximized && useWorkbenchLayout.getState().focus !== layout.maximized)
    layout.setMaximized(null);
  return true;
}

function openBesideChat(tabId: TabId): void {
  const layout = useWorkbenchLayout.getState();
  if (layout.maximized) layout.setMaximized(null);
  openTarget(tabId, { aside: true });
}

export const useNavigationStore = create<NavigationState>((set, get) => {
  const go = (next: NavigationRoute, mode: 'push' | 'replace' | 'skip') => {
    const state = get();
    const previousOwner = ownerOf(state);
    const nextOwner = ownerOf(next);
    const leaving = !sameOwner(previousOwner, nextOwner);
    const drawers = useMobileDrawer.getState();
    const sessionExplorers = { ...state.sessionExplorers };
    if (leaving && previousOwner?.kind === 'session') {
      sessionExplorers[previousOwner.id] = {
        ...sessionExplorers[previousOwner.id],
        drawerOpen: drawers.drawer === 'explorer',
      };
    }
    const enteringSession = leaving && nextOwner?.kind === 'session' ? nextOwner.id : null;
    const firstSessionVisit = enteringSession !== null && !sessionExplorers[enteringSession];
    const collapsesForWidth = firstSessionVisit && explorerSqueezesTabs();
    if (firstSessionVisit)
      sessionExplorers[enteringSession] = collapsesForWidth ? { collapsed: true } : {};
    if (leaving) {
      useWorkbenchLayout.setState({
        explorerAutoCollapsed:
          nextOwner?.kind === 'project' &&
          !usePreferences.getState().workspaceSidebarCollapsed &&
          explorerSqueezesTabs(),
      });
    }
    drawers.setDrawer(
      enteringSession &&
        sessionExplorers[enteringSession]?.drawerOpen &&
        window.matchMedia?.(NARROW_WINDOW_QUERY).matches
        ? 'explorer'
        : null,
    );
    if (next.view === 'workbench' && next.projectId) rememberProject(next.projectId);
    set({
      ...next,
      sessionExplorers,
      ...(mode === 'push'
        ? { backStack: [...state.backStack, routeOf(state)], forwardStack: [] }
        : {}),
      settingsSection: 'general',
    });
    if (firstSessionVisit && !collapsesForWidth) {
      void sessionExplorerIsEmpty(enteringSession).then((collapsed) => {
        if (get().sessionExplorers[enteringSession]?.collapsed === undefined)
          get().setSessionExplorerCollapsed(enteringSession, collapsed);
      });
    }
  };

  const openSession = (sessionId: string, afterReveal?: () => void): boolean => {
    const state = get();
    if (state.view !== 'chat' || state.sessionId !== sessionId) {
      if (!leaveViews(() => openSession(sessionId, afterReveal))) return false;
      const landing = state.view === 'chat' && state.sessionId === null;
      go(
        { ...routeOf(state), view: 'chat', target: null, sessionId },
        landing ? 'replace' : 'push',
      );
    } else {
      const drawers = useMobileDrawer.getState();
      if (drawers.drawer !== 'explorer') drawers.setDrawer(null);
    }
    revealOwnChat(get(), afterReveal);
    return true;
  };

  const revealInProject = (
    tabId: TabId,
    projectId: string,
    keep = false,
    afterReveal?: () => void,
  ): boolean => {
    if (!get().openProject(projectId)) return false;
    useWorkbenchLayout
      .getState()
      .reveal(tabId, { kind: 'project', id: projectId }, keep, afterReveal);
    return true;
  };

  const openGeneralChat = (chat: WorkspaceChat, sessionId: string): boolean => {
    if (!chat.subagent) return openSession(sessionId);
    if (chat.projectId !== null) return revealInProject(`chat:${sessionId}`, chat.projectId);
    return openSession(rootSessionOf(sessionId), () => openBesideChat(`chat:${sessionId}`));
  };

  return {
    view: 'chat',
    target: null,
    projectId: null,
    sessionId: null,
    backStack: [],
    forwardStack: [],
    settingsSection: 'general',
    restoreRequest: null,
    sessionExplorers: {},
    setSessionExplorerCollapsed: (sessionId, collapsed) =>
      set((state) => ({
        sessionExplorers: {
          ...state.sessionExplorers,
          [sessionId]: { ...state.sessionExplorers[sessionId], collapsed },
        },
      })),

    requestChatRestore: (sessionId, projectId, title, open) => {
      set({
        restoreRequest: {
          title: title || t('shell.new_chat'),
          restore: async () => {
            await updateSession(sessionId, { archived: false });
            return open ?? (() => void get().openChat(sessionId, projectId));
          },
        },
      });
    },

    navigate: (next) => {
      if (typeof next !== 'string') {
        if (next.page === 'projects') return get().openProject(next.entryId);
        if (next.page === 'chat') {
          if (next.sessionId) return get().openChat(next.sessionId, next.projectId);
          void get().newChat(next.projectId);
          return true;
        }
        if (next.page === 'settings') return get().openSettings(next.section);
      }
      const view = typeof next === 'string' ? next : next.page;
      const target = typeof next === 'string' ? null : next;
      const page = target && pageOf(target.page);
      if (target && !page) {
        showToast({ variant: 'error', title: t('shell.this_feature_isn_t') });
        return false;
      }
      const state = get();
      if (!leaveViews(() => get().navigate(next))) return false;
      if (view === state.view) {
        if (target) set({ target });
      } else go({ ...routeOf(state), view, target }, liveProject(state) ? 'push' : 'skip');
      if (target) page?.open?.(target);
      return true;
    },

    goBack: () => {
      const state = get();
      const prev = state.backStack.at(-1);
      if (prev === undefined || !leaveViews(() => get().goBack())) return false;
      go(prev, 'skip');
      set({
        backStack: state.backStack.slice(0, -1),
        forwardStack: [routeOf(state), ...state.forwardStack],
      });
      revealOwnChat(prev);
      return true;
    },

    goForward: () => {
      const state = get();
      const next = state.forwardStack[0];
      if (next === undefined || !leaveViews(() => get().goForward())) return false;
      go(next, 'skip');
      set({
        backStack: [...state.backStack, routeOf(state)],
        forwardStack: state.forwardStack.slice(1),
      });
      revealOwnChat(next);
      return true;
    },

    openProject: (id) => {
      const state = get();
      if (state.view === 'workbench' && state.projectId === id) {
        useMobileDrawer.getState().setDrawer(null);
        return true;
      }
      if (!leaveViews(() => get().openProject(id))) return false;
      go(
        { ...routeOf(state), view: 'workbench', target: null, projectId: id },
        liveProject(state) ? 'push' : 'skip',
      );
      return true;
    },

    openSources: () => get().navigate('sources'),

    newChat: async (projectId) => {
      if (!window.nisyro) return null;
      try {
        const sessionId = await createSession(projectId);
        if (projectId === null) openSession(sessionId);
        else revealInProject(`chat:${sessionId}`, projectId);
        return sessionId;
      } catch (cause) {
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_create_chat_2'),
          description: errorMessage(cause),
        });
        return null;
      }
    },

    settleLanding: async (projectId = null) => {
      const sessionId = await createSession(projectId);
      const state = get();
      if (projectId === null) {
        if (state.view === 'chat' && state.sessionId === null) openSession(sessionId);
      } else if (state.view === 'workbench' && state.projectId === projectId) {
        const layout = useWorkbenchLayout.getState();
        if (emptyProjectId(layout) === projectId) layout.openTab(`chat:${sessionId}`);
      }
    },

    openChat: (sessionId, projectId) => {
      if (projectId !== null) return revealInProject(`chat:${sessionId}`, projectId);
      const cached = useSessions.getState().chats[sessionId];
      if (cached) return openGeneralChat(cached, sessionId);
      void agentClient['open-session']({ sessionId })
        .then((chat) => {
          useSessions.getState().putChat(sessionId, chat);
          openGeneralChat(chat, sessionId);
        })
        .catch((cause: unknown) =>
          showToast({
            variant: 'error',
            title: t('shell.couldn_t_open_chat'),
            description: errorMessage(cause),
          }),
        );
      return true;
    },

    openChatTab: (sessionId, projectId) => revealInProject(`chat:${sessionId}`, projectId),

    openDocument: (key, options) => {
      const owner = ownerOf(get());
      if (!owner) return false;
      useWorkbenchLayout.getState().reveal(documentTabId(key), owner, options?.keep);
      return true;
    },

    openReplyFile: (key, sessionId, projectId) => {
      const state = get();
      if (state.view === 'workbench' && state.projectId)
        return openExistingReplyFile(key) || revealInProject(documentTabId(key), state.projectId);
      const besideChat = () => {
        const layout = useWorkbenchLayout.getState();
        if (layout.maximized) layout.setMaximized(null);
        if (!openExistingReplyFile(key)) openTarget(documentTabId(key), { aside: true });
      };
      if (state.view === 'chat' && state.sessionId) {
        besideChat();
        return true;
      }
      if (projectId !== null) return revealInProject(documentTabId(key), projectId);
      return openSession(rootSessionOf(sessionId), besideChat);
    },

    openTerminal: (projectId) => revealInProject(`terminal:${projectId}`, projectId),

    openSettings: (section) => {
      if (section === 'mcp') return get().navigate({ page: 'connectors' });
      if (!get().navigate('settings')) return false;
      if (section) set({ settingsSection: section });
      return true;
    },

    newProject: () => {
      const state = get();
      if (ownerOf(state) === null) {
        if (state.sessionId) {
          if (!openSession(state.sessionId)) return false;
        } else void get().newChat(null);
      }
      useEntryDialog.getState().open({ action: 'project', id: null });
      return true;
    },
  };
});

useWorkbenchLayout.subscribe((layout, previous) => {
  const { owner } = layout;
  if (owner?.kind !== 'session' || !layout.ready || !previous.ready) return;
  if (!sameOwner(owner, previous.owner)) return;
  const chatTab: TabId = `chat:${owner.id}`;
  if (!hasTab(previous.root, chatTab) || hasTab(layout.root, chatTab)) return;
  const navigation = useNavigationStore.getState();
  if (navigation.view === 'chat' && navigation.sessionId === owner.id)
    void navigation.newChat(null);
});
