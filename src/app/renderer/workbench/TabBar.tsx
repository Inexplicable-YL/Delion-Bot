import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LockClosedIcon, XMarkIcon as X } from '@heroicons/react/24/outline';
import type { GroupNode, TabId } from '../../../core/protocol/workbench';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../../../ui/ContextMenu';
import { cn } from '../../../ui/cn';
import { horizontalWheelRef } from '../../../ui/use-horizontal-wheel';
import { useWorkbenchLayout } from './layout-store';
import { kindOf, registry, titleOf } from './registry';
import { fileIconUrl } from '../../../ui/file-icon-url';
import { ExplorerRevealButton } from './ExplorerState';
import {
  encodeTabDrag,
  getCurrentTabDrag,
  tabReorder,
  hasTabDrag,
  parseTabDrag,
  setCurrentTabDrag,
  tabDragType,
} from './tab-dnd';
import { GroupToolbar } from './GroupToolbar';
import { IconButton } from '../../../ui/IconButton';
import { acceptsSessionDrop, openDroppedSession } from '../navigation/session-dnd';
import { isChatUploadPath } from '../../../modules/workspace/contract';
import { useWorkspaceStore } from '../../../modules/workspace/view';
import { parseDocumentTabId } from '../../../modules/document/view';
import { t } from '../../../core/protocol/i18n';

export function TabBar({
  group,
  unfocused,
  showReveal,
}: {
  group: GroupNode;
  unfocused: boolean;
  showReveal: boolean;
}) {
  const queryClient = useQueryClient();
  const directory = useWorkspaceStore((s) => s.workspace.directory);
  const openTab = useWorkbenchLayout((s) => s.openTab);
  const closeTab = useWorkbenchLayout((s) => s.closeTab);
  const closeTabs = useWorkbenchLayout((s) => s.closeTabs);
  const moveTab = useWorkbenchLayout((s) => s.moveTab);
  const togglePin = useWorkbenchLayout((s) => s.togglePin);
  const keepTab = useWorkbenchLayout((s) => s.keepTab);
  const [reorder, setReorder] = useState<ReturnType<typeof tabReorder>>(null);
  const tabRefs = useRef(new Map<TabId, HTMLDivElement>());
  const [revealActiveTab] = useState(() => {
    let revealed: HTMLDivElement | null = null;
    return (element: HTMLDivElement, active: boolean) => {
      if (!active) {
        if (revealed === element) revealed = null;
        return;
      }
      if (revealed === element) return;
      revealed = element;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
  });

  const setTabRef = (tab: TabId) => (element: HTMLDivElement | null) => {
    if (!element) return;
    tabRefs.current.set(tab, element);
    revealActiveTab(element, tab === group.active);
    return () => {
      tabRefs.current.delete(tab);
    };
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, tab: TabId) => {
    if (event.target !== event.currentTarget) return;
    const index = group.tabs.indexOf(tab);
    let targetIndex: number;
    switch (event.key) {
      case 'ArrowLeft':
        targetIndex = (index - 1 + group.tabs.length) % group.tabs.length;
        break;
      case 'ArrowRight':
        targetIndex = (index + 1) % group.tabs.length;
        break;
      case 'Home':
        targetIndex = 0;
        break;
      case 'End':
        targetIndex = group.tabs.length - 1;
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        openTab(tab, group.id);
        return;
      default:
        return;
    }
    event.preventDefault();
    const target = group.tabs[targetIndex]!;
    openTab(target, group.id);
    tabRefs.current.get(target)?.focus();
  };

  const reorderAt = (event: DragEvent<HTMLDivElement>, tab: TabId) => {
    const bar = event.currentTarget;
    return tabReorder(
      group,
      tab,
      tabRefs.current,
      event.clientX - bar.getBoundingClientRect().left + bar.scrollLeft,
    );
  };
  const endDrag = () => {
    setCurrentTabDrag(null);
    setReorder(null);
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasTabDrag(event.dataTransfer) && !acceptsSessionDrop(event.dataTransfer.types)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const drag = getCurrentTabDrag();
    if (drag?.fromGroup === group.id) {
      const next = reorderAt(event, drag.tabId);
      if (next?.to !== reorder?.to || next?.shift !== reorder?.shift) setReorder(next);
    }
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const fromSidebar = acceptsSessionDrop(event.dataTransfer.types);
    if (!fromSidebar && !hasTabDrag(event.dataTransfer)) return;
    if (event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    const payload = fromSidebar ? null : parseTabDrag(event.dataTransfer.getData(tabDragType));
    if (!fromSidebar) endDrag();
    if (payload?.fromGroup === group.id) {
      const position = reorderAt(event, payload.tabId);
      if (position && position.from !== position.to)
        moveTab(payload.tabId, group.id, group.id, position.to);
      return;
    }
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-tab]');
    let index = group.tabs.length;
    if (target) {
      const tab = target.dataset.tab as TabId;
      index = Math.max(0, group.tabs.indexOf(tab));
      const rect = target.getBoundingClientRect();
      if (event.clientX > rect.left + rect.width / 2) index += 1;
    }
    if (fromSidebar) openDroppedSession(event.dataTransfer, group.id, index);
    else if (payload) moveTab(payload.tabId, payload.fromGroup, group.id, index);
  };

  const activeTab = group.active;
  if (!group.tabs.length) return null;

  return (
    <div className="relative z-raised @container flex min-h-toolbar min-w-0 shrink-0 items-center gap-2 px-app">
      {showReveal && <ExplorerRevealButton className="self-center" />}
      <div
        ref={horizontalWheelRef}
        role="tablist"
        aria-label={
          activeTab
            ? t('shell.tab', { title: titleOf(activeTab, queryClient) })
            : t('shell.tab_group_tabs')
        }
        className="glass relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-full p-1 [scrollbar-width:none]"
        onDragOver={onDragOver}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setReorder(null);
        }}
        onDrop={onDrop}
      >
        {group.tabs.map((tab, index) => {
          const dragging = index === reorder?.from;
          const shifted =
            reorder &&
            ((index > reorder.from && index <= reorder.to) ||
              (index < reorder.from && index >= reorder.to));
          const active = group.active === tab;
          const isPinned = group.pinned?.includes(tab) ?? false;
          const isPreview = group.preview === tab;
          const { icon: Icon, file, label: Label, wide } = registry[kindOf(tab)];
          const isWide = wide?.(tab) ?? false;
          const title = titleOf(tab, queryClient);
          const fileIcon = file ? fileIconUrl(title) : null;
          const document = parseDocumentTabId(tab);
          const readOnly = document !== null && isChatUploadPath(directory, document.entryId);
          const labelClass = cn(
            'min-w-0 truncate px-0.5 text-left text-ui-subhead',
            isPreview && 'italic',
            unfocused && 'text-ink-2',
          );
          return (
            <ContextMenu key={tab}>
              <ContextMenuTrigger asChild>
                <div
                  aria-controls={`tabpanel-${group.id}`}
                  aria-selected={active}
                  data-tab={tab}
                  data-active={active}
                  draggable
                  id={`tab-${group.id}-${tab}`}
                  ref={setTabRef(tab)}
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  style={shifted ? { transform: `translateX(${reorder.shift}px)` } : undefined}
                  className={cn(
                    'group/tab relative flex min-h-control-sm touch:min-h-control-lg min-w-32 max-w-64 shrink-0 select-none items-center gap-1.5 px-1.5 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink',
                    isWide && '@lg:max-w-lg',
                    'rounded-full motion-safe:not-data-entered:animate-fade-in',
                    dragging && 'invisible',
                    reorder && 'motion-safe:transition-transform duration-fast ease-out-strong',
                    active ? 'bg-surface text-ink shadow-hairline' : 'text-ink-2 hover:bg-hover',
                  )}
                  onAnimationEnd={(event) => {
                    if (event.target === event.currentTarget)
                      event.currentTarget.dataset.entered = '';
                  }}
                  onClick={() => openTab(tab, group.id)}
                  onDoubleClick={() => keepTab(tab, group.id)}
                  onKeyDown={(event) => onTabKeyDown(event, tab)}
                  onDragStart={(event) => {
                    setCurrentTabDrag({ tabId: tab, fromGroup: group.id });
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData(
                      tabDragType,
                      encodeTabDrag({ tabId: tab, fromGroup: group.id }),
                    );
                  }}
                  onDragEnd={endDrag}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    if (!isPinned) closeTab(tab, group.id);
                  }}
                >
                  {fileIcon ? (
                    <img alt="" className="size-4 shrink-0" draggable={false} src={fileIcon} />
                  ) : (
                    <Icon className="size-4 shrink-0" />
                  )}
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    {Label ? (
                      <Label className={labelClass} preview={isPreview} tabId={tab} />
                    ) : (
                      <span
                        className={labelClass}
                        title={isPreview ? t('shell.preview_double_click_to', { title }) : title}
                      >
                        {title}
                      </span>
                    )}
                    {readOnly && (
                      <span className="shrink-0 text-ink-2" title={t('shell.read_only_attachment')}>
                        <LockClosedIcon aria-hidden="true" className="size-4" />
                        <span className="sr-only">{t('shell.read_only_attachment_2')}</span>
                      </span>
                    )}
                  </div>
                  {!isPinned && (
                    <IconButton
                      size="xs"
                      aria-hidden
                      className="relative after:absolute after:-inset-1 after:content-['']"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        closeTab(tab, group.id);
                      }}
                    >
                      <X />
                    </IconButton>
                  )}
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {isPreview && (
                  <ContextMenuItem onSelect={() => keepTab(tab, group.id)}>
                    {t('shell.keep')}
                  </ContextMenuItem>
                )}
                <ContextMenuItem onSelect={() => togglePin(tab, group.id)}>
                  {isPinned ? t('shell.unpin') : t('shell.pin')}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => closeTab(tab, group.id)}>
                  {t('shell.close')}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => closeTabs(group.id, 'others', tab)}>
                  {t('shell.close_others')}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={
                    !group.tabs
                      .slice(group.tabs.indexOf(tab) + 1)
                      .some((right) => !(group.pinned ?? []).includes(right))
                  }
                  onSelect={() => closeTabs(group.id, 'right', tab)}
                >
                  {t('shell.close_tabs_to_the')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
      <GroupToolbar group={group} />
    </div>
  );
}
