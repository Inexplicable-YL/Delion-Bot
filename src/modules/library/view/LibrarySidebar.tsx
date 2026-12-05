import { useState, type ReactNode } from 'react';
import {
  ArrowUpTrayIcon,
  ChatBubbleLeftRightIcon,
  ChevronUpIcon,
  EllipsisHorizontalIcon,
  PhotoIcon,
  PlusIcon,
  RectangleStackIcon,
} from '@heroicons/react/24/outline';
import { Collapse, CollapseChevron } from '../../../ui/Collapse';
import { FileIcon } from '../../../ui/FileIcon';
import { IconButton } from '../../../ui/IconButton';
import { PanelHeader } from '../../../ui/PanelHeader';
import { SidebarIcon } from '../../../ui/SidebarIcon';
import { formatBytes } from '../../../ui/format-bytes';
import type { OutlineIcon } from '../../../ui/outline-icon';
import { cn } from '../../../ui/cn';
import type { LibraryItem } from '../contract';
import type { LibrarySourceFilter } from './library-filter';

const RECENT_COLLAPSED = 5;
const RECENT_EXPANDED = 15;

const sources: Array<{ id: LibrarySourceFilter; label: string; icon: OutlineIcon }> = [
  { id: 'all', label: '全部', icon: RectangleStackIcon },
  { id: 'share', label: '对话文件', icon: ChatBubbleLeftRightIcon },
  { id: 'upload', label: '上传附件', icon: ArrowUpTrayIcon },
  { id: 'reply', label: '回复图片', icon: PhotoIcon },
];

const rowClass =
  'flex min-w-0 items-center rounded-control px-2 text-left text-ui-body transition-colors duration-base touch:min-h-row-regular';
const idleRow = 'text-ink-2 hover:bg-hover hover:text-ink';

function SidebarSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-labelledby={id}>
      <h3>
        <button
          aria-expanded={open}
          className="flex h-control-xs w-full items-center gap-1 rounded-control px-2 text-left text-ui-subhead text-ink-2 transition-colors duration-base hover:text-ink"
          id={id}
          onClick={() => setOpen(!open)}
          type="button"
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <CollapseChevron open={open} />
        </button>
      </h3>
      <Collapse open={open}>
        <div className="grid gap-px pt-1">{children}</div>
      </Collapse>
    </section>
  );
}

function FileRow({ item, onOpen }: { item: LibraryItem; onOpen: (item: LibraryItem) => void }) {
  return (
    <button
      className={cn(rowClass, idleRow, 'h-control-sm gap-2.5')}
      onClick={() => onOpen(item)}
      title={`${item.name} · ${item.sessionTitle}`}
      type="button"
    >
      <FileIcon className="size-5" path={item.name} />
      <span className="truncate">{item.name}</span>
    </button>
  );
}

export function LibrarySidebar({
  source,
  onSourceChange,
  items,
  favorites,
  onOpen,
  onCreate,
  onCollapse,
}: {
  source: LibrarySourceFilter;
  onSourceChange: (source: LibrarySourceFilter) => void;
  items: LibraryItem[];
  favorites: string[];
  onOpen: (item: LibraryItem) => void;
  onCreate: () => void;
  onCollapse: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const recent = items.slice(0, expanded ? RECENT_EXPANDED : RECENT_COLLAPSED);
  const favored = items.filter((item) => favorites.includes(item.path));
  const totalSize = formatBytes(items.reduce((sum, item) => sum + item.size, 0));
  return (
    <>
      <PanelHeader className="justify-between pl-4" variant="plain">
        <h2 className="min-w-0 truncate text-ui-title-3 text-ink">资料</h2>
        <IconButton
          aria-controls="library-sidebar"
          aria-expanded
          aria-label="收起资料侧栏"
          onClick={onCollapse}
          title="收起资料侧栏"
        >
          <SidebarIcon />
        </IconButton>
      </PanelHeader>
      <div className="px-2 pb-3">
        <button
          className="flex h-control-md w-full items-center gap-2 rounded-control bg-hover px-3 text-left text-ui-body text-ink transition-colors duration-base hover:bg-hover-strong disabled:pointer-events-none disabled:text-ink-3"
          disabled={!window.delionBot}
          onClick={onCreate}
          type="button"
        >
          <PlusIcon aria-hidden className="size-5 shrink-0" />
          新建笔记
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-2 pb-3">
        <nav aria-label="资料来源" className="grid gap-px">
          {sources.map(({ id, label, icon: Icon }) => {
            const active = source === id;
            const count =
              id === 'all' ? items.length : items.filter((item) => item.source === id).length;
            return (
              <button
                aria-current={active ? 'page' : undefined}
                className={cn(
                  rowClass,
                  'h-control-sm gap-2.5',
                  active ? 'bg-selected text-ink' : idleRow,
                )}
                key={id}
                onClick={() => onSourceChange(id)}
                type="button"
              >
                <Icon
                  aria-hidden
                  className={cn('size-5 shrink-0', active ? 'text-accent-ink' : 'text-ink-2')}
                />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {count > 0 && (
                  <span className="text-ui-caption tabular-nums text-ink-2">{count}</span>
                )}
              </button>
            );
          })}
        </nav>
        {favored.length > 0 && (
          <SidebarSection id="library-favorites" title="收藏">
            {favored.map((item) => (
              <FileRow item={item} key={item.path} onOpen={onOpen} />
            ))}
          </SidebarSection>
        )}
        {recent.length > 0 && (
          <SidebarSection id="library-recent" title="最近">
            {recent.map((item) => (
              <FileRow item={item} key={item.path} onOpen={onOpen} />
            ))}
            {items.length > RECENT_COLLAPSED && (
              <button
                aria-expanded={expanded}
                className={cn(rowClass, idleRow, 'h-control-sm gap-2.5')}
                onClick={() => setExpanded(!expanded)}
                type="button"
              >
                {expanded ? (
                  <ChevronUpIcon aria-hidden className="size-5 shrink-0" />
                ) : (
                  <EllipsisHorizontalIcon aria-hidden className="size-5 shrink-0" />
                )}
                <span className="truncate">{expanded ? '收起' : '展开显示'}</span>
              </button>
            )}
          </SidebarSection>
        )}
      </div>
      {items.length > 0 && (
        <footer className="border-t border-line px-4 py-3 text-ui-caption tabular-nums text-ink-2">
          共 {items.length} 项{totalSize && ` · ${totalSize}`}
        </footer>
      )}
    </>
  );
}
