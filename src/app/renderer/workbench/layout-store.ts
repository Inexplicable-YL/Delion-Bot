import { create } from 'zustand';
import { useEditorSettings } from '../../../modules/document/view/viewers/editor-settings';
import {
  type GroupNode,
  type LayoutNode,
  type SplitOrientation,
  type TabId,
  type WorkbenchLayout,
  type WorkbenchOwner,
  sameOwner,
  maxLayoutNodes,
  maxTabsPerGroup,
} from '../../../core/protocol/workbench';
import { relocateWorkspacePath } from '../../../modules/workspace/contract';
import {
  clampRatio,
  collapseEmptyGroups,
  countNodes,
  createDefaultLayout,
  findGroup,
  nextGroupId,
  nodeAtPath,
  parseWorkbenchLayout,
  removeGroup,
  replaceAtPath,
  replaceGroupNode,
  updateGroup,
  walkGroups,
} from './layout-schema';
import type { EdgeZone } from './tab-dnd';
import { workspaceClient } from '../../../modules/workspace/view';
import { terminalClient } from '../../../modules/terminal/view';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

const PERSIST_DEBOUNCE_MS = 800;

const CAPACITY_LIMIT_REACHED = 'shell.the_workgroup_limit_has';

function notifyCapacityLimit() {
  showToast({ variant: 'error', title: t(CAPACITY_LIMIT_REACHED) });
}

export function isFileTab(tabId: TabId): boolean {
  return tabId.startsWith('document:');
}

type Store = {
  owner: WorkbenchOwner | null;
  root: LayoutNode;
  focus: string;
  maximized: string | null;
  explorerAutoCollapsed: boolean;
  lastFileTab: TabId | null;
  documentChatSessions: Record<string, string>;
  ready: boolean;
  pendingReveal: {
    tabId: TabId;
    owner: WorkbenchOwner;
    keep: boolean;
    afterReveal?: () => void;
  } | null;
  init(owner: WorkbenchOwner): Promise<void>;
  reveal(tabId: TabId, owner: WorkbenchOwner, keep?: boolean, afterReveal?: () => void): void;
  openTab(
    tabId: TabId,
    targetGroupId?: string,
    options?: { preview?: boolean; index?: number },
  ): void;
  keepTab(tabId: TabId, groupId?: string): void;
  closeTab(tabId: TabId, groupId?: string): void;
  closeTabs(groupId: string, mode: 'others' | 'right' | 'all', anchor?: TabId): void;
  togglePin(tabId: TabId, groupId: string): void;
  moveTab(tabId: TabId, fromGroupId: string, toGroupId: string, targetIndex?: number): void;
  moveTabToEdge(tabId: TabId, fromGroupId: string, targetGroupId: string, zone: EdgeZone): void;
  splitGroup(groupId: string, orientation: SplitOrientation, emptyNew?: boolean): void;
  setMaximized(groupId: string | null): void;
  setRatio(path: number[], ratio: number): void;
  focusGroup(groupId: string): void;
  relocatePaths(from: string, to: string): void;
  persistTimer: ReturnType<typeof setTimeout> | null;
  pendingSaves: Promise<boolean>[];
  initToken: number;
};

export function emptyProjectId({ owner, ready, root }: Store): string | null {
  return ready && owner?.kind === 'project' && walkGroups(root).every((group) => !group.tabs.length)
    ? owner.id
    : null;
}

function saveLayoutNow() {
  if (typeof window === 'undefined' || !window.nisyro) return Promise.resolve(false);
  const { owner, root, focus, maximized } = useWorkbenchLayout.getState();
  if (!owner) return Promise.resolve(true);
  const pending = workspaceClient
    .saveLayout({ owner, layout: { root, focus, maximized } })
    .then(() => true)
    .catch(() => false);
  useWorkbenchLayout.setState((state) => ({ pendingSaves: [...state.pendingSaves, pending] }));
  void pending.then(() =>
    useWorkbenchLayout.setState((state) => ({
      pendingSaves: state.pendingSaves.filter((save) => save !== pending),
    })),
  );
  return pending;
}

export async function saveWorkbenchLayout(): Promise<boolean> {
  const { persistTimer } = useWorkbenchLayout.getState();
  if (persistTimer) clearTimeout(persistTimer);
  useWorkbenchLayout.setState({ persistTimer: null });
  const previous = await Promise.all(useWorkbenchLayout.getState().pendingSaves);
  if (previous.some((saved) => !saved)) return false;
  if (!useWorkbenchLayout.getState().ready) return true;
  return saveLayoutNow();
}

export function closeTabEverywhere(tabId: TabId): void {
  for (const group of walkGroups(useWorkbenchLayout.getState().root))
    if (group.tabs.includes(tabId)) useWorkbenchLayout.getState().closeTab(tabId, group.id);
}

function schedulePersist() {
  const { persistTimer } = useWorkbenchLayout.getState();
  if (persistTimer) clearTimeout(persistTimer);
  useWorkbenchLayout.setState({
    persistTimer: setTimeout(() => {
      useWorkbenchLayout.setState({ persistTimer: null });
      void saveLayoutNow();
    }, PERSIST_DEBOUNCE_MS),
  });
}

function flushPersist() {
  const { persistTimer } = useWorkbenchLayout.getState();
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  useWorkbenchLayout.setState({ persistTimer: null });
  void saveLayoutNow();
}

export const useWorkbenchLayout = create<Store>((set, get) => ({
  owner: null,
  root: createDefaultLayout().root,
  focus: 'primary',
  maximized: null,
  explorerAutoCollapsed: false,
  lastFileTab: null,
  documentChatSessions: {},
  ready: false,
  pendingReveal: null,
  persistTimer: null,
  pendingSaves: [],
  initToken: 0,

  relocatePaths: (from, to) => {
    const remapTab = (tab: TabId): TabId => {
      if (!tab.startsWith('document:')) return tab;
      const colon = tab.indexOf(':');
      return `${tab.slice(0, colon)}:${relocateWorkspacePath(tab.slice(colon + 1), from, to)}` as TabId;
    };
    let root = get().root;
    for (const group of walkGroups(root))
      root = updateGroup(root, group.id, (current) => ({
        ...current,
        tabs: [...new Set(current.tabs.map(remapTab))],
        active: current.active ? remapTab(current.active) : null,
        ...(current.pinned ? { pinned: [...new Set(current.pinned.map(remapTab))] } : {}),
      }));
    set({ root });
    schedulePersist();
  },

  reveal: (tabId, owner, keep = false, afterReveal) => {
    if (get().ready && sameOwner(get().owner, owner)) {
      get().openTab(tabId, undefined, { preview: isFileTab(tabId) });
      if (keep) get().keepTab(tabId);
      afterReveal?.();
      return;
    }
    set({ pendingReveal: { tabId, owner, keep, afterReveal } });
  },

  init: async (owner) => {
    if (get().ready && sameOwner(get().owner, owner)) return;
    flushPersist();
    const token = get().initToken + 1;
    set({ initToken: token, ready: false });
    let saved: WorkbenchLayout | null = null;
    let loadFailed = false;
    if (typeof window !== 'undefined' && window.nisyro) {
      try {
        saved = await workspaceClient.layout(owner);
      } catch (cause) {
        loadFailed = true;
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_load_layout'),
          description: errorMessage(cause),
        });
      }
    }
    if (token !== get().initToken) return;
    const layout = parseWorkbenchLayout(saved);
    const next = collapseEmptyGroups(layout ?? createDefaultLayout());
    set({
      owner,
      root: next.root,
      focus: next.focus,
      maximized: next.maximized,
      lastFileTab: null,
      ready: true,
    });
    const { pendingReveal } = get();
    if (pendingReveal) {
      set({ pendingReveal: null });
      if (sameOwner(pendingReveal.owner, owner))
        get().reveal(pendingReveal.tabId, owner, pendingReveal.keep, pendingReveal.afterReveal);
    }
    if (!loadFailed) schedulePersist();
  },

  openTab: (tabId, targetGroupId, options) => {
    if (isFileTab(tabId)) set({ lastFileTab: tabId });
    const { root, focus } = get();
    if (!targetGroupId) {
      const existing = walkGroups(root).find((group) => group.tabs.includes(tabId));
      if (existing) {
        if (existing.active !== tabId || focus !== existing.id) {
          set({
            root: updateGroup(root, existing.id, (group) => ({ ...group, active: tabId })),
            focus: existing.id,
          });
          schedulePersist();
        }
        return;
      }
    }
    const fallback = findGroup(root, focus) ?? walkGroups(root)[0];
    if (!fallback) return;
    const groupId = targetGroupId && findGroup(root, targetGroupId) ? targetGroupId : fallback.id;
    const group = findGroup(root, groupId)!;
    if (group.tabs.includes(tabId)) {
      set({
        root: updateGroup(root, groupId, (node) => ({ ...node, active: tabId })),
        focus: groupId,
      });
      schedulePersist();
      return;
    }
    const preview = options?.preview && !useEditorSettings.getState().newTabs;
    const replaced = preview ? group.preview : undefined;
    if (!replaced && group.tabs.length >= maxTabsPerGroup) {
      notifyCapacityLimit();
      return;
    }
    set({
      root: updateGroup(root, groupId, (node) => ({
        ...node,
        tabs: replaced
          ? node.tabs.map((tab) => (tab === replaced ? tabId : tab))
          : node.tabs.toSpliced(
              Math.max(node.pinned?.length ?? 0, options?.index ?? node.tabs.length),
              0,
              tabId,
            ),
        active: tabId,
        preview: preview ? tabId : node.preview,
      })),
      focus: groupId,
    });
    schedulePersist();
  },

  keepTab: (tabId, groupId) => {
    const { root } = get();
    const group = groupId
      ? findGroup(root, groupId)
      : walkGroups(root).find((node) => node.preview === tabId);
    if (!group || group.preview !== tabId) return;
    set({ root: updateGroup(root, group.id, (node) => ({ ...node, preview: undefined })) });
    schedulePersist();
  },

  closeTab: (tabId, groupId) => {
    const { root, focus, maximized } = get();
    const group = findGroup(root, groupId ?? focus);
    if (!group || !group.tabs.includes(tabId)) return;
    const index = group.tabs.indexOf(tabId);
    const tabs = group.tabs.filter((tab) => tab !== tabId);
    const active = group.active === tabId ? (tabs[index] ?? tabs[index - 1] ?? null) : group.active;
    let nextRoot = updateGroup(root, group.id, (node) => {
      const pinned = node.pinned?.filter((tab) => tab !== tabId);
      return {
        ...node,
        tabs,
        active,
        pinned: pinned?.length ? pinned : undefined,
        preview: node.preview === tabId ? undefined : node.preview,
      };
    });
    let nextFocus = focus;
    let nextMaximized = maximized;
    if (!tabs.length && root.type === 'split') {
      const order = walkGroups(root).map((node) => node.id);
      const position = order.indexOf(group.id);
      const neighbor = order[position + 1] ?? order[position - 1] ?? null;
      nextRoot = removeGroup(nextRoot, group.id);
      nextFocus = neighbor ?? walkGroups(nextRoot)[0]!.id;
      if (nextMaximized === group.id) nextMaximized = null;
    }
    set({ root: nextRoot, focus: nextFocus, maximized: nextMaximized });
    if (
      tabId.startsWith('terminal:') &&
      !walkGroups(nextRoot).some((node) => node.tabs.includes(tabId))
    )
      void terminalClient.closeProject(tabId.slice('terminal:'.length)).catch((cause: unknown) => {
        console.error(cause);
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_close_terminal'),
          description: errorMessage(cause),
        });
      });
    schedulePersist();
  },

  closeTabs: (groupId, mode, anchor) => {
    const group = findGroup(get().root, groupId);
    if (!group) return;
    const anchorTab = anchor ?? group.active;
    const index = anchorTab ? group.tabs.indexOf(anchorTab) : -1;
    const pinned = group.pinned ?? [];
    const notPinned = (tab: TabId) => !pinned.includes(tab);
    const victims =
      mode === 'all'
        ? group.tabs.filter(notPinned)
        : anchorTab && index >= 0
          ? mode === 'others'
            ? group.tabs.filter((tab) => tab !== anchorTab && notPinned(tab))
            : group.tabs.slice(index + 1).filter(notPinned)
          : [];
    for (const victim of victims) get().closeTab(victim, groupId);
  },

  togglePin: (tabId, groupId) => {
    const { root } = get();
    const group = findGroup(root, groupId);
    if (!group?.tabs.includes(tabId)) return;
    const pinned = group.pinned ?? [];
    const nextPinned = pinned.includes(tabId)
      ? pinned.filter((tab) => tab !== tabId)
      : [...pinned, tabId];
    const tabs = [...nextPinned, ...group.tabs.filter((tab) => !nextPinned.includes(tab))];
    set({
      root: updateGroup(root, groupId, (node) => ({
        ...node,
        tabs,
        pinned: nextPinned.length ? nextPinned : undefined,
        preview: node.preview === tabId ? undefined : node.preview,
      })),
    });
    schedulePersist();
  },

  moveTab: (tabId, fromGroupId, toGroupId, targetIndex) => {
    const { root } = get();
    const source = findGroup(root, fromGroupId);
    const destination = findGroup(root, toGroupId);
    if (!source || !destination || !source.tabs.includes(tabId)) return;
    const sameGroup = fromGroupId === toGroupId;
    const sourceTabs = source.tabs.filter((tab) => tab !== tabId);
    const destinationTabs = destination.tabs.filter((tab) => tab !== tabId);
    const pinnedCount = (destination.pinned ?? []).filter((tab) => tab !== tabId).length;
    const staysPinned = source.pinned?.includes(tabId) ?? false;
    const upper = staysPinned ? pinnedCount : destinationTabs.length;
    const index = Math.max(staysPinned ? 0 : pinnedCount, Math.min(targetIndex ?? upper, upper));
    destinationTabs.splice(index, 0, tabId);
    const pinnedSet = new Set(destination.pinned ?? []);
    if (staysPinned) pinnedSet.add(tabId);
    else pinnedSet.delete(tabId);
    const nextPinned = destinationTabs.filter((tab) => pinnedSet.has(tab));
    let nextRoot = updateGroup(root, fromGroupId, (group) => {
      const preview = group.preview === tabId ? undefined : group.preview;
      if (sameGroup)
        return {
          ...group,
          tabs: destinationTabs,
          active: group.active,
          pinned: nextPinned.length ? nextPinned : undefined,
          preview,
        };
      const pinned = group.pinned?.filter((tab) => tab !== tabId);
      return {
        ...group,
        tabs: sourceTabs,
        active: source.active === tabId ? (sourceTabs.at(-1) ?? null) : source.active,
        pinned: pinned?.length ? pinned : undefined,
        preview,
      };
    });
    if (!sameGroup)
      nextRoot = updateGroup(nextRoot, toGroupId, (group) => ({
        ...group,
        tabs: destinationTabs,
        active: tabId,
        pinned: nextPinned.length ? nextPinned : undefined,
        preview: group.preview === tabId ? undefined : group.preview,
      }));
    set(collapseEmptyGroups({ root: nextRoot, focus: toGroupId, maximized: get().maximized }));
    schedulePersist();
  },

  moveTabToEdge: (tabId, fromGroupId, targetGroupId, zone) => {
    const { root } = get();
    const target = findGroup(root, targetGroupId);
    if (!target || !findGroup(root, fromGroupId)?.tabs.includes(tabId)) return;
    if (fromGroupId === targetGroupId && target.tabs.length === 1) return;
    const orientation: SplitOrientation =
      zone === 'left' || zone === 'right' ? 'vertical' : 'horizontal';
    const newGroup: GroupNode = { type: 'group', id: nextGroupId(root), tabs: [], active: null };
    const children = zone === 'left' || zone === 'top' ? [newGroup, target] : [target, newGroup];
    const nextRoot = replaceGroupNode(root, targetGroupId, () => ({
      type: 'split',
      orientation,
      ratio: 0.5,
      children,
    }));
    if (countNodes(nextRoot) > maxLayoutNodes) {
      notifyCapacityLimit();
      return;
    }
    set({ root: nextRoot, maximized: null });
    get().moveTab(tabId, fromGroupId, newGroup.id);
  },

  splitGroup: (groupId, orientation, emptyNew = false) => {
    const { root } = get();
    const group = findGroup(root, groupId);
    if (!group?.active) return;
    const newGroup: GroupNode = {
      type: 'group',
      id: nextGroupId(root),
      tabs: emptyNew ? [] : [group.active],
      active: emptyNew ? null : group.active,
    };
    const nextRoot = replaceGroupNode(root, groupId, () => ({
      type: 'split',
      orientation,
      ratio: 0.5,
      children: [group, newGroup],
    }));
    if (countNodes(nextRoot) > maxLayoutNodes) {
      notifyCapacityLimit();
      return;
    }
    set({ root: nextRoot, focus: newGroup.id, maximized: null });
    schedulePersist();
  },

  setMaximized: (groupId) => {
    const { root } = get();
    if (groupId !== null && !findGroup(root, groupId)) return;
    set(groupId ? { maximized: groupId, focus: groupId } : { maximized: null });
    schedulePersist();
  },

  setRatio: (path, ratio) => {
    const { root } = get();
    const node = nodeAtPath(root, path);
    if (!node || node.type !== 'split') return;
    const next = clampRatio(ratio);
    if (next === node.ratio) return;
    set({ root: replaceAtPath(root, path, { ...node, ratio: next }) });
    schedulePersist();
  },

  focusGroup: (groupId) => {
    if (get().focus === groupId || !findGroup(get().root, groupId)) return;
    set({ focus: groupId });
    schedulePersist();
  },
}));
