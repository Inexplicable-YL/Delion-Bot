import { t as i18nT } from './i18n';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type KeyboardEvent,
  type DragEvent,
  type MouseEvent,
} from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  DocumentTextIcon as FileText,
  FolderIcon as Folder,
  FolderIcon as FolderKanban,
} from '@heroicons/react/24/outline';
import { cn } from './cn';
import { CollapseChevron } from './Collapse';
import { fileIconUrl } from './file-icon-url';
import { ErrorText } from './Alert';
import { t } from './i18n';

export interface ExplorerItem {
  gitIgnored?: boolean;
  id: string;
  parentId: string | null;
  name: string;
  container?: boolean;
  project?: boolean;
  badge?: ReactNode;
  icon?: ComponentType<{ className?: string; strokeWidth?: number }>;
  accent?: string;
  title?: string;
  readOnly?: boolean;
  importable?: boolean;
}

export const explorerDragType = 'application/x-nisyro-entry';
export const explorerSelectionDragType = 'application/x-nisyro-entries';

export function draggedEntryIds(data: DataTransfer): string[] {
  const selection = data.getData(explorerSelectionDragType);
  if (selection) return JSON.parse(selection) as string[];
  const entry = data.getData(explorerDragType);
  return entry ? [entry] : [];
}

export interface ExplorerPending {
  parentId: string | null;
  kind: 'file' | 'folder';
  onSubmit: (name: string) => Promise<string | null>;
  onCancel: () => void;
}

const explorerCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

export function Explorer({
  items,
  expanded,
  selected,
  folderReveal,
  onExpand,
  onSelect,
  label,
  actions,
  onMove,
  canDrop,
  onImportFiles,
  onOpenToSide,
  sortItems = false,
  pending,
  onActivate,
  onTreeCommit,
  onMarkedChange,
  comfortable = false,
}: {
  items: ExplorerItem[];
  expanded: string[];
  selected: string | null;
  folderReveal?: { id: string; key: string } | null;
  onExpand: (id: string, open: boolean) => void;
  onSelect: (id: string) => void;
  label: string;
  actions?: (item: ExplorerItem, selection: string[]) => ReactNode;
  onMove?: (dragIds: string[], targetId: string | null) => void;
  canDrop?: (dragId: string, targetId: string) => boolean;
  onImportFiles?: (files: File[], targetId: string | null) => void;
  onOpenToSide?: (id: string) => void;
  sortItems?: boolean;
  pending?: ExplorerPending | null;
  onActivate?: (id: string) => void;
  onTreeCommit?: () => void;
  onMarkedChange?: (ids: string[]) => void;
  comfortable?: boolean;
}) {
  'use no memo';
  const root = useRef<HTMLDivElement>(null);
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const [marked, setMarked] = useState<string[]>([]);
  const mark = (ids: string[]) => {
    setMarked(ids);
    onMarkedChange?.(ids);
  };
  const [anchor, setAnchor] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [externalDropTarget, setExternalDropTarget] = useState<string | null>(null);
  const children = useMemo(() => {
    const children = new Map<string | null, ExplorerItem[]>();
    for (const item of items) {
      const group = children.get(item.parentId) ?? [];
      group.push(item);
      children.set(item.parentId, group);
    }
    if (sortItems) {
      for (const group of children.values())
        group.sort((a, b) => {
          const aBranch = Boolean(a.container || children.has(a.id));
          const bBranch = Boolean(b.container || children.has(b.id));
          return Number(bBranch) - Number(aBranch) || explorerCollator.compare(a.name, b.name);
        });
    }
    return children;
  }, [items, sortItems]);
  const open = useMemo(() => new Set(expanded), [expanded]);
  const visible = useMemo(() => {
    const rows: { item: ExplorerItem; level: number }[] = [];
    const visited = new Set<string>();
    const walk = (parentId: string | null, level: number) => {
      for (const item of children.get(parentId) ?? []) {
        if (visited.has(item.id)) continue;
        visited.add(item.id);
        rows.push({ item, level });
        if (open.has(item.id)) walk(item.id, level + 1);
      }
    };
    walk(null, 1);
    return rows;
  }, [children, open]);
  const getItemKey = useCallback((index: number) => visible[index]!.item.id, [visible]);
  const pendingAt = pending
    ? pending.parentId === null
      ? { index: 0, level: 1 }
      : (() => {
          const index = visible.findIndex((v) => v.item.id === pending.parentId);
          return index < 0
            ? { index: 0, level: 1 }
            : { index: index + 1, level: visible[index]!.level + 1 };
        })()
    : null;
  const pendingAnchor = pendingAt ? Math.min(pendingAt.index, visible.length - 1) : -1;
  const virtualized = visible.length > 100;
  const [scrollMargin, setScrollMargin] = useState(0);
  const [rowHeight, setRowHeight] = useState(28);
  const scrollElement = () => {
    let element = root.current?.parentElement ?? null;
    while (element && !/(auto|scroll)/.test(getComputedStyle(element).overflowY))
      element = element.parentElement;
    return element;
  };
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: scrollElement,
    initialOffset: () => scrollElement()?.scrollTop ?? 0,
    estimateSize: () => rowHeight,
    getItemKey,
    scrollMargin,
    overscan: 8,
    enabled: virtualized,
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range);
      return pendingAnchor >= 0
        ? [...new Set([...indices, pendingAnchor])].sort((a, b) => a - b)
        : indices;
    },
  });
  const [position] = useState(() => ({
    selected: null as string | null,
    folderRevealKey: undefined as string | undefined,
    pendingAnchor: -1,
    frame: 0,
    focus: null as number | null,
  }));
  const measureGeometry = (tree: HTMLDivElement, scroller: HTMLElement) => {
    const token = getComputedStyle(tree)
      .getPropertyValue(comfortable ? '--spacing-row-compact' : '--spacing')
      .trim();
    const spacing = Number.parseFloat(token);
    const unit = token.endsWith('rem')
      ? Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
      : 1;
    if (Number.isFinite(spacing)) setRowHeight(spacing * unit * (comfortable ? 1 : 7));
    setScrollMargin(
      tree.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
    );
  };
  const [observeGeometry] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const tree = root.current;
    const scroller = scrollElement();
    if (!tree || !scroller) return;
    const measure = () => measureGeometry(tree, scroller);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(tree);
    if (element.parentElement) observer.observe(element.parentElement);
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(position.frame);
      position.pendingAnchor = -1;
    };
  });
  const attachTree = (tree: HTMLDivElement | null) => {
    root.current = tree;
    if (!tree) return;
    onTreeCommit?.();
    const folderRevealKey = folderReveal?.key;
    const selectionChanged =
      position.selected !== selected ||
      (folderRevealKey !== undefined && position.folderRevealKey !== folderRevealKey);
    const pendingChanged = position.pendingAnchor !== pendingAnchor;
    const syncPosition = () => {
      position.selected = selected;
      position.folderRevealKey = folderRevealKey;
      position.pendingAnchor = pendingAnchor;
      if (virtualized && pendingChanged && pendingAnchor >= 0) {
        virtualizer.scrollToIndex(pendingAnchor, { align: 'auto' });
        return;
      }
      if (!selectionChanged || selected === null) return;
      const index = visible.findIndex((row) => row.item.id === selected);
      if (index < 0) return;
      const behavior = window.matchMedia(
        '(pointer: fine) and (prefers-reduced-motion: no-preference)',
      ).matches
        ? 'smooth'
        : 'auto';
      if (virtualized) virtualizer.scrollToIndex(index, { align: 'auto', behavior });
      else
        tree
          .querySelector(`[data-tree-index="${index}"]`)
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
    };
    cancelAnimationFrame(position.frame);
    if (virtualized && (selectionChanged || pendingChanged))
      position.frame = requestAnimationFrame(syncPosition);
    else syncPosition();
  };
  const virtualRows = virtualizer.getVirtualItems();
  const rendered = virtualized
    ? virtualRows.map((row) => ({ ...visible[row.index]!, index: row.index, start: row.start }))
    : visible.map((row, index) => ({ ...row, index, start: 0 }));
  const parentOf = useMemo(() => new Map(items.map((item) => [item.id, item.parentId])), [items]);
  const projectIds = useMemo(
    () => new Set(items.filter((item) => item.project).map((item) => item.id)),
    [items],
  );
  const trailOf = (id: string | null): string[] => {
    const chain: string[] = [];
    for (let current = id; current; current = parentOf.get(current) ?? null) chain.unshift(current);
    return chain;
  };
  const visibleIds = new Set(visible.map((row) => row.item.id));
  const selection = marked.filter((id) => visibleIds.has(id));
  const isSelected = (id: string) => (selection.length ? selection.includes(id) : selected === id);
  const selectionOf = (id: string) => (selection.includes(id) ? selection : [id]);
  const clickRow = (event: MouseEvent, index: number, item: ExplorerItem) => {
    const toggle = event.ctrlKey || event.metaKey;
    if ((toggle || event.shiftKey) && !item.readOnly) {
      const base = selection.length
        ? selection
        : selected && visibleIds.has(selected) && selected !== item.id
          ? [selected]
          : [];
      if (event.shiftKey) {
        const origin = anchor ?? base[0] ?? item.id;
        const from = visible.findIndex((row) => row.item.id === origin);
        const start = from < 0 ? index : Math.min(from, index);
        const end = from < 0 ? index : Math.max(from, index);
        const range = visible
          .slice(start, end + 1)
          .filter((row) => !row.item.readOnly)
          .map((row) => row.item.id);
        mark(toggle ? [...new Set([...base, ...range])] : range);
        setAnchor(origin);
      } else {
        mark(base.includes(item.id) ? base.filter((id) => id !== item.id) : [...base, item.id]);
        setAnchor(item.id);
      }
      return;
    }
    mark([]);
    setAnchor(item.id);
    if (event.altKey && onOpenToSide) onOpenToSide(item.id);
    else onSelect(item.id);
  };
  const selectedTrail = new Set<string>();
  for (
    let current: string | null | undefined = selected;
    current;
    current = parentOf.get(current) ?? null
  ) {
    if (selectedTrail.has(current)) break;
    selectedTrail.add(current);
  }
  const typeahead = useRef({ query: '', at: 0 });
  const resetDrag = () => {
    setDragIds(null);
    setDropTarget(null);
    setExternalDropTarget(null);
  };
  const focusItem = (index: number) => {
    position.focus = index;
    if (virtualized) virtualizer.scrollToIndex(index, { align: 'auto' });
    const element = root.current?.querySelector<HTMLElement>(`[data-tree-index="${index}"]`);
    if (element) {
      element.focus();
      position.focus = null;
    }
  };
  const keyDown = (event: KeyboardEvent, index: number, item: ExplorerItem, branch: boolean) => {
    let target = index;
    if (event.key === 'ArrowDown') target = Math.min(visible.length - 1, index + 1);
    else if (event.key === 'ArrowUp') target = Math.max(0, index - 1);
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = visible.length - 1;
    else if (event.key === 'ArrowRight') {
      if (branch && !open.has(item.id)) onExpand(item.id, true);
      else if (branch && visible[index + 1]?.item.parentId === item.id) target = index + 1;
    } else if (event.key === 'ArrowLeft') {
      if (branch && open.has(item.id)) onExpand(item.id, false);
      else {
        const parent = visible.findIndex((v) => v.item.id === item.parentId);
        if (parent >= 0) target = parent;
      }
    } else if (event.key === 'Escape' && selection.length) {
      mark([]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      mark([]);
      onSelect(item.id);
    } else if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing
    ) {
      const now = event.timeStamp;
      const query =
        now - typeahead.current.at < 700 ? typeahead.current.query + event.key : event.key;
      typeahead.current = { query, at: now };
      const lower = query.toLocaleLowerCase();
      const next = [...visible.slice(index + 1), ...visible.slice(0, index + 1)].findIndex(
        ({ item: candidate }) => candidate.name.toLocaleLowerCase().startsWith(lower),
      );
      if (next < 0) return;
      target = (index + 1 + next) % visible.length;
    } else return;
    event.preventDefault();
    focusItem(target);
  };
  const droppable = (drag: string[], target: string) =>
    !drag.includes(target) &&
    !items.some((item) => item.id === target && item.readOnly) &&
    (!canDrop || drag.every((id) => canDrop(id, target)));
  const anchorBranch = (item: ExplorerItem, drag: string[] | null): string | null =>
    item.parentId !== null &&
    !items.some(
      (candidate) =>
        candidate.id === item.parentId &&
        candidate.readOnly &&
        !(drag === null && candidate.importable),
    ) &&
    (drag === null || droppable(drag, item.parentId))
      ? item.parentId
      : null;
  const isFileDrag = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const fileDropTarget = (item: ExplorerItem, branch: boolean): string | null =>
    branch && (!item.readOnly || item.importable) ? item.id : anchorBranch(item, null);
  const dragProps =
    onMove || onImportFiles
      ? (item: ExplorerItem, branch: boolean) => ({
          draggable: Boolean(onMove) && !item.readOnly,
          onDragStart: (event: DragEvent) => {
            if (!onMove) return;
            setDropTarget(null);
            setExternalDropTarget(null);
            const dragged = selectionOf(item.id);
            const ids = dragged.filter(
              (id) => !trailOf(parentOf.get(id) ?? null).some((parent) => dragged.includes(parent)),
            );
            event.dataTransfer.effectAllowed = 'copyMove';
            event.dataTransfer.setData(explorerDragType, item.id);
            event.dataTransfer.setData(explorerSelectionDragType, JSON.stringify(ids));
            event.dataTransfer.setData(
              'text/plain',
              items
                .filter((candidate) => ids.includes(candidate.id))
                .map((candidate) => candidate.name)
                .join('\n'),
            );
            setDragIds(ids);
          },
          onDragEnd: () => {
            resetDrag();
          },
          onDragOver: (event: DragEvent) => {
            if (onImportFiles && isFileDrag(event)) {
              const target = fileDropTarget(item, branch);
              if (target === null) {
                if (externalDropTarget !== null) setExternalDropTarget(null);
                return;
              }
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              if (externalDropTarget !== target) setExternalDropTarget(target);
              return;
            }
            if (!dragIds) return;
            const target = branch
              ? droppable(dragIds, item.id)
                ? item.id
                : null
              : anchorBranch(item, dragIds);
            if (target === null) {
              if (dropTarget !== null) setDropTarget(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            if (dropTarget !== target) setDropTarget(target);
          },
          onDrop: (event: DragEvent) => {
            if (onImportFiles && isFileDrag(event)) {
              const target = fileDropTarget(item, branch);
              if (target === null) return;
              event.preventDefault();
              onImportFiles(Array.from(event.dataTransfer.files), target);
              resetDrag();
              return;
            }
            event.preventDefault();
            const drag = dragIds ?? draggedEntryIds(event.dataTransfer);
            const target = branch ? item.id : anchorBranch(item, drag);
            if (drag.length && onMove && target && droppable(drag, target)) onMove(drag, target);
            resetDrag();
          },
        })
      : undefined;
  const activeDrop = dropTarget ?? externalDropTarget;
  return (
    <div className="contents" ref={virtualized ? observeGeometry : undefined}>
      <div
        ref={attachTree}
        role="tree"
        aria-label={label}
        aria-multiselectable
        className={cn('grid min-w-0 w-full content-start gap-0', comfortable ? 'px-1 pb-1' : 'p-1')}
        style={
          virtualized
            ? {
                position: 'relative',
                display: 'block',
                height: `calc(${virtualizer.getTotalSize()}px + 0.5rem)`,
              }
            : undefined
        }
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          resetDrag();
        }}
        onDragEnd={resetDrag}
        onDragOver={(event) => {
          if (onImportFiles && isFileDrag(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(event) => {
          if (!onImportFiles || !isFileDrag(event)) return;
          if (event.defaultPrevented) return;
          event.preventDefault();
          onImportFiles(Array.from(event.dataTransfer.files), null);
          resetDrag();
        }}
      >
        {pending && visible.length === 0 && pendingAt && (
          <PendingRow
            key="pending"
            pending={pending}
            level={pendingAt.level}
            comfortable={comfortable}
          />
        )}
        {rendered.map(({ item, level, index, start }) => {
          const branch = Boolean(item.container || children.has(item.id));
          const fileIcon = !branch && !item.icon ? fileIconUrl(item.name) : null;
          const Icon = item.icon ?? (item.project ? FolderKanban : branch ? Folder : FileText);
          const showIcon = !branch || item.project || item.accent !== undefined;
          const accent = item.accent ? { color: item.accent } : undefined;
          const ancestors = trailOf(item.parentId);
          const dropRegion =
            activeDrop !== null && (activeDrop === item.id || ancestors.includes(activeDrop));
          return (
            <div
              key={item.id}
              data-index={index}
              className="min-w-0"
              ref={virtualized ? virtualizer.measureElement : undefined}
              style={
                virtualized
                  ? {
                      position: 'absolute',
                      left: '0.25rem',
                      right: '0.25rem',
                      top: 0,
                      transform: `translateY(calc(${start - scrollMargin}px + 0.25rem))`,
                    }
                  : undefined
              }
            >
              {pending && pendingAt?.index === index && (
                <PendingRow pending={pending} level={pendingAt.level} comfortable={comfortable} />
              )}
              <div
                role="treeitem"
                ref={(element) => {
                  if (!element || position.focus !== index) return;
                  position.focus = null;
                  element.focus();
                }}
                data-tree-index={index}
                aria-posinset={(children.get(item.parentId) ?? []).indexOf(item) + 1}
                aria-setsize={children.get(item.parentId)?.length}
                aria-label={item.name}
                aria-level={level}
                aria-expanded={branch ? open.has(item.id) : undefined}
                aria-selected={isSelected(item.id)}
                tabIndex={
                  selected === item.id ||
                  (!visible.some((v) => v.item.id === selected) && index === 0)
                    ? 0
                    : -1
                }
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget) keyDown(event, index, item, branch);
                }}
                {...dragProps?.(item, branch)}
                onMouseDown={(event) => {
                  if (event.shiftKey) event.preventDefault();
                }}
                onClick={(event) => {
                  event.currentTarget.focus();
                  clickRow(event, index, item);
                }}
                onDoubleClick={() => {
                  if (!branch) onActivate?.(item.id);
                }}
                onContextMenu={(event) => {
                  if (!selection.includes(item.id)) mark([]);
                  const trigger = event.currentTarget.querySelector<HTMLButtonElement>(
                    '[data-slot="dropdown-menu-trigger"]',
                  );
                  if (trigger) {
                    event.preventDefault();
                    trigger.click();
                  }
                }}
                className={cn(
                  'group isolate relative flex min-w-0 cursor-default items-center pr-1 text-ui-body outline-none before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:bottom-px before:-z-10 before:transition-colors focus-visible:ring-2 focus-visible:ring-accent',
                  comfortable
                    ? 'h-row-compact gap-2.5 rounded-control before:rounded-control'
                    : 'h-7 gap-1.5 rounded-chip before:rounded-chip',
                  isSelected(item.id)
                    ? 'before:bg-selected text-ink'
                    : 'text-ink-2 hover:text-ink hover:before:bg-hover',
                  dropRegion && 'rounded-none bg-accent-tint text-ink',
                )}
                style={{ paddingLeft: `calc(var(--spacing) * ${2 + (level - 1) * 4})` }}
              >
                {folderReveal?.id === item.id && (
                  <span
                    key={folderReveal.key}
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 top-0 bottom-px -z-10 animate-folder-reveal rounded-chip bg-accent-tint opacity-0 motion-reduce:animate-none"
                  />
                )}
                {Array.from({ length: level - 1 }, (_, guide) =>
                  projectIds.has(ancestors[guide] ?? '') ? null : (
                    <span
                      key={guide}
                      aria-hidden
                      className={cn(
                        'absolute inset-y-0 w-px -translate-x-1/2',
                        selectedTrail.has(ancestors[guide] ?? '') ? 'bg-line-strong' : 'bg-line',
                      )}
                      style={{ left: `calc(var(--spacing) * ${4 + guide * 4})` }}
                    />
                  ),
                )}
                {branch && (
                  <button
                    type="button"
                    aria-label={t(open.has(item.id) ? i18nT('ui.collapse') : i18nT('ui.expand'), {
                      name: item.name,
                    })}
                    tabIndex={-1}
                    className={cn(
                      'grid shrink-0 place-items-center',
                      comfortable ? 'size-5' : 'size-4',
                    )}
                    onClick={(event) => {
                      event.stopPropagation();
                      onExpand(item.id, !open.has(item.id));
                    }}
                  >
                    <CollapseChevron open={open.has(item.id)} />
                  </button>
                )}
                {showIcon &&
                  (fileIcon ? (
                    <img
                      alt=""
                      className={cn('shrink-0', comfortable ? 'size-5' : 'size-4')}
                      draggable={false}
                      src={fileIcon}
                    />
                  ) : (
                    <Icon
                      className={cn('shrink-0 text-ink-2', comfortable ? 'size-5' : 'size-4')}
                      style={accent}
                    />
                  ))}
                <span
                  className={cn('min-w-0 flex-1 truncate', item.gitIgnored && 'text-ink-2')}
                  onPointerOver={(event) => {
                    const name = event.currentTarget;
                    const title =
                      item.title ?? (name.scrollWidth > name.clientWidth ? item.name : null);
                    if (title) name.title = title;
                    else name.removeAttribute('title');
                  }}
                >
                  {item.name}
                </span>
                {item.badge && (
                  <span className="text-ui-subhead tabular-nums text-ink-2">{item.badge}</span>
                )}
                {actions && (
                  <span
                    className="shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 has-[[data-state=open]]:opacity-100 max-md:opacity-100"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {actions(item, selectionOf(item.id))}
                  </span>
                )}
              </div>
              {pending && pendingAt?.index === visible.length && index === visible.length - 1 && (
                <PendingRow pending={pending} level={pendingAt.level} comfortable={comfortable} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PendingRow({
  pending,
  level,
  comfortable,
}: {
  pending: ExplorerPending;
  level: number;
  comfortable: boolean;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const settled = useRef(false);
  const submit = async () => {
    if (busy.current || settled.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      settled.current = true;
      pending.onCancel();
      return;
    }
    busy.current = true;
    const failure = await pending.onSubmit(trimmed);
    busy.current = false;
    if (failure === null) settled.current = true;
    else setError(failure);
  };
  const Icon = pending.kind === 'folder' ? Folder : FileText;
  return (
    <div
      className="relative grid min-w-0 gap-0.5 pr-1"
      style={{ paddingLeft: `calc(var(--spacing) * ${2 + (level - 1) * 4})` }}
    >
      <div
        className={cn(
          'flex min-w-0 items-center',
          comfortable ? 'h-row-compact gap-2.5' : 'h-7 gap-1.5',
        )}
      >
        <Icon className={cn('shrink-0 text-ink-2', comfortable ? 'size-5' : 'size-4')} />
        <input
          autoFocus
          aria-label={t(
            pending.kind === 'folder' ? i18nT('ui.new_folder_name') : i18nT('ui.new_file_name'),
          )}
          aria-invalid={error !== null}
          aria-describedby={error ? 'explorer-pending-error' : undefined}
          className={cn(
            'h-6 min-w-0 flex-1 rounded-chip border bg-surface px-1.5 text-ui-body text-ink outline-none',
            error ? 'border-danger focus:border-danger' : 'border-accent',
          )}
          spellCheck={false}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              void submit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              settled.current = true;
              pending.onCancel();
            }
          }}
          onBlur={() => void submit()}
        />
      </div>
      {error && (
        <ErrorText className="ml-5.5" id="explorer-pending-error">
          {error}
        </ErrorText>
      )}
    </div>
  );
}
