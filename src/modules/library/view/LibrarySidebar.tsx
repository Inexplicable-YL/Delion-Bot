import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import {
  ArrowUpTrayIcon,
  ChatBubbleLeftRightIcon,
  ChevronUpIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
  RectangleStackIcon,
} from '@heroicons/react/24/outline';
import { FileIcon } from '../../../ui/FileIcon';
import { IconButton } from '../../../ui/IconButton';
import { PanelHeader } from '../../../ui/PanelHeader';
import { SidebarIcon } from '../../../ui/SidebarIcon';
import { SidebarSection } from '../../../ui/SidebarSection';
import type { OutlineIcon } from '../../../ui/outline-icon';
import { cn } from '../../../ui/cn';
import type { LibraryItem, LibraryUploadKind } from '../contract';
import { librarySourceGroup, type LibrarySourceFilter } from './library-filter';
import type { OfficeDocumentFormat } from '../../document/contract';
import { CreateFileMenu } from './CreateFileMenu';

const RECENT_COLLAPSED = 5;
const RECENT_EXPANDED = 15;

const sources: Array<{ id: LibrarySourceFilter; label: string; icon: OutlineIcon }> = [
  { id: 'all', label: 'library.all', icon: RectangleStackIcon },
  { id: 'share', label: 'library.session_file', icon: ChatBubbleLeftRightIcon },
  { id: 'upload', label: 'library.upload_attachments', icon: ArrowUpTrayIcon },
];

const rowClass =
  'flex min-h-row-compact min-w-0 items-center rounded-control px-2 text-left text-ui-body transition-colors duration-base touch:min-h-row-regular';
const idleRow = 'text-ink-2 hover:bg-hover hover:text-ink';

function FileRow({ item, onOpen }: { item: LibraryItem; onOpen: (item: LibraryItem) => void }) {
  return (
    <button
      className={cn(rowClass, idleRow, 'gap-2.5')}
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
  onCreateOffice,
  onUpload,
  creating,
  onCollapse,
}: {
  source: LibrarySourceFilter;
  onSourceChange: (source: LibrarySourceFilter) => void;
  items: LibraryItem[];
  favorites: string[];
  onOpen: (item: LibraryItem) => void;
  onCreate: () => void;
  onCreateOffice: (format: OfficeDocumentFormat) => void;
  onUpload: (kind: LibraryUploadKind) => void;
  creating: boolean;
  onCollapse: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const recent = items.slice(0, expanded ? RECENT_EXPANDED : RECENT_COLLAPSED);
  const favored = items.filter((item) => favorites.includes(item.path));
  return (
    <>
      <PanelHeader className="justify-between pl-4" variant="plain">
        <h2 className="min-w-0 truncate text-ui-title-3 text-ink">
          {i18nT('library.information')}
        </h2>
        <IconButton
          aria-controls="library-sidebar"
          aria-expanded
          aria-label={i18nT('library.collapse_information_sidebar')}
          onClick={onCollapse}
          title={i18nT('library.collapse_information_sidebar')}
        >
          <SidebarIcon />
        </IconButton>
      </PanelHeader>
      <div className="px-2 pb-3">
        <CreateFileMenu
          busy={creating}
          onCreateNote={onCreate}
          onCreateOffice={onCreateOffice}
          onUpload={onUpload}
        >
          <button
            className="flex h-control-md w-full items-center gap-2 rounded-control px-3 text-left text-ui-body text-ink transition-colors duration-base hover:bg-hover disabled:pointer-events-none disabled:text-ink-3"
            disabled={!window.nisyro || creating}
            type="button"
          >
            <PlusIcon aria-hidden className="size-5 shrink-0" />
            {i18nT('library.create')}
          </button>
        </CreateFileMenu>
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overflow-x-hidden px-2 pb-3"
        data-slot="library-sidebar-content"
      >
        <nav aria-label={i18nT('library.source')} className="grid gap-px">
          {sources.map(({ id, label, icon: Icon }) => {
            const active = source === id;
            const count =
              id === 'all'
                ? items.length
                : items.filter((item) => librarySourceGroup(item.source) === id).length;
            return (
              <button
                aria-current={active ? 'page' : undefined}
                className={cn(rowClass, 'gap-2.5', active ? 'bg-selected text-ink' : idleRow)}
                key={id}
                onClick={() => onSourceChange(id)}
                type="button"
              >
                <Icon
                  aria-hidden
                  className={cn('size-5 shrink-0', active ? 'text-accent-ink' : 'text-ink-2')}
                />
                <span className="min-w-0 flex-1 truncate">{i18nT(label)}</span>
                {count > 0 && (
                  <span className="text-ui-caption tabular-nums text-ink-2">{count}</span>
                )}
              </button>
            );
          })}
        </nav>
        {favored.length > 0 && (
          <SidebarSection title={i18nT('library.collection')}>
            <div className="grid gap-px">
              {favored.map((item) => (
                <FileRow item={item} key={item.path} onOpen={onOpen} />
              ))}
            </div>
          </SidebarSection>
        )}
        {recent.length > 0 && (
          <SidebarSection title={i18nT('library.recently')}>
            <div className="grid gap-px">
              {recent.map((item) => (
                <FileRow item={item} key={item.path} onOpen={onOpen} />
              ))}
              {items.length > RECENT_COLLAPSED && (
                <button
                  aria-expanded={expanded}
                  className={cn(rowClass, idleRow, 'gap-2.5')}
                  onClick={() => setExpanded(!expanded)}
                  type="button"
                >
                  {expanded ? (
                    <ChevronUpIcon aria-hidden className="size-5 shrink-0" />
                  ) : (
                    <EllipsisHorizontalIcon aria-hidden className="size-5 shrink-0" />
                  )}
                  <span className="truncate">
                    {expanded ? i18nT('library.collapse') : i18nT('library.expand_display')}
                  </span>
                </button>
              )}
            </div>
          </SidebarSection>
        )}
      </div>
    </>
  );
}
