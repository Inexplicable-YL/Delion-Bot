import { ChatBubbleLeftIcon, StarIcon } from '@heroicons/react/24/outline';
import { formatBytes } from '../../../ui/format-bytes';
import type { LibraryItem } from '../contract';
import { LibraryItemMenu, revealOnHover, type LibraryItemActions } from './LibraryItemMenu';
import { LibraryThumbnail } from './LibraryThumbnail';
import { librarySourceGroup, librarySourceLabels, modifiedLabel } from './library-filter';

interface LibraryItemsProps {
  items: LibraryItem[];
  favorites: readonly string[];
  now: number;
  actions: LibraryItemActions;
}

function metaOf(item: LibraryItem, now: number): string {
  return [
    modifiedLabel(item.modifiedAt, now),
    formatBytes(item.size) ?? '0 B',
    item.source === 'share'
      ? item.folder || null
      : librarySourceLabels[librarySourceGroup(item.source)],
  ]
    .filter(Boolean)
    .join(' · ');
}

function FavoriteMark() {
  return <StarIcon aria-label="已收藏" className="size-4 shrink-0 text-ink-2" role="img" />;
}

export function LibraryList({ items, favorites, now, actions }: LibraryItemsProps) {
  return (
    <ul
      aria-label="资料列表"
      className="overflow-hidden rounded-card bg-surface shadow-card in-data-wallpaper:bg-(--wallpaper-panel)"
    >
      {items.map((item) => (
        <li
          className="group flex min-h-row-comfy items-center gap-3 border-b border-line px-3 py-2 transition-colors duration-base last:border-0 hover:bg-hover"
          key={item.path}
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
            onClick={() => actions.open(item)}
            title={item.name}
            type="button"
          >
            <span className="flex size-control-md shrink-0 items-center justify-center overflow-hidden rounded-chip bg-inset in-data-wallpaper:bg-field">
              <LibraryThumbnail item={item} />
            </span>
            <span className="grid min-w-0">
              <span className="truncate text-ui-body text-ink">{item.name}</span>
              <span className="truncate text-ui-subhead text-ink-2 tabular-nums">
                {metaOf(item, now)}
              </span>
            </span>
          </button>
          <button
            className="hidden w-1/4 min-w-0 items-center gap-1.5 text-ui-callout text-ink-2 hover:text-ink md:flex"
            onClick={() => actions.openChat(item)}
            title={`打开对话：${item.sessionTitle}`}
            type="button"
          >
            <ChatBubbleLeftIcon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{item.sessionTitle}</span>
          </button>
          <span className="flex size-4 shrink-0">
            {favorites.includes(item.path) && <FavoriteMark />}
          </span>
          <LibraryItemMenu
            actions={actions}
            className={revealOnHover}
            favorite={favorites.includes(item.path)}
            item={item}
          />
        </li>
      ))}
    </ul>
  );
}

export function LibraryGrid({ items, favorites, now, actions }: LibraryItemsProps) {
  return (
    <ul
      aria-label="资料列表"
      className="grid grid-cols-2 gap-app-gap @xl:grid-cols-3 @3xl:grid-cols-4"
    >
      {items.map((item) => (
        <li className="group relative min-w-0" key={item.path}>
          <button
            className="grid w-full gap-2 rounded-card text-left"
            onClick={() => actions.open(item)}
            title={item.name}
            type="button"
          >
            <span className="block aspect-4/3 overflow-hidden rounded-card bg-inset shadow-hairline transition-opacity duration-base group-hover:opacity-90 in-data-wallpaper:bg-(--wallpaper-panel)">
              <LibraryThumbnail item={item} preview />
            </span>
            <span className="grid min-w-0 px-1">
              <span className="truncate text-ui-body text-ink">{item.name}</span>
              <span className="flex min-w-0 items-center gap-1 text-ui-subhead text-ink-2">
                <ChatBubbleLeftIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{item.sessionTitle}</span>
                <span aria-hidden>·</span>
                <span className="shrink-0 tabular-nums">{modifiedLabel(item.modifiedAt, now)}</span>
              </span>
            </span>
          </button>
          {favorites.includes(item.path) && (
            <span className="glass pointer-events-none absolute top-2 left-2 flex size-control-xs items-center justify-center rounded-control">
              <FavoriteMark />
            </span>
          )}
          <LibraryItemMenu
            actions={actions}
            className={`glass absolute top-2 right-2 ${revealOnHover}`}
            favorite={favorites.includes(item.path)}
            item={item}
          />
        </li>
      ))}
    </ul>
  );
}
