import { t as i18nT } from '../../../core/protocol/i18n';
import { ChatBubbleLeftIcon, StarIcon } from '@heroicons/react/24/outline';
import { formatBytes } from '../../../ui/format-bytes';
import { siteTitle, providerNames, type DeployedSite } from '../../deploy/contract';
import { SiteThumbnail } from '../../deploy/view';
import type { LibraryItem } from '../contract';
import { LibraryItemMenu, revealOnHover, type LibraryItemActions } from './LibraryItemMenu';
import { LibraryThumbnail } from './LibraryThumbnail';
import { librarySourceGroup, librarySourceLabels, modifiedLabel } from './library-filter';

type LibraryItemsProps =
  | {
      sites: DeployedSite[];
      now: number;
      openSite: (siteId: string) => void;
    }
  | {
      items: LibraryItem[];
      favorites: readonly string[];
      now: number;
      actions: LibraryItemActions;
    };

function metaOf(item: LibraryItem, now: number): string {
  return [
    modifiedLabel(item.modifiedAt, now),
    formatBytes(item.size) ?? '0 B',
    item.source === 'share'
      ? item.folder || null
      : i18nT(librarySourceLabels[librarySourceGroup(item.source)]),
  ]
    .filter(Boolean)
    .join(' · ');
}

function FavoriteMark() {
  return (
    <StarIcon
      aria-label={i18nT('library.collected')}
      className="size-4 shrink-0 text-ink-2"
      role="img"
    />
  );
}

function entries(props: LibraryItemsProps, preview: boolean) {
  if ('sites' in props)
    return props.sites.map((site) => ({
      key: site.id,
      name: siteTitle(site),
      open: () => props.openSite(site.id),
      thumbnail: (
        <SiteThumbnail className="size-full aspect-auto rounded-none shadow-none" site={site} />
      ),

      meta: [
        modifiedLabel(site.updatedAt, props.now),
        formatBytes(site.lastState.totalBytes),
        i18nT(providerNames[site.provider]),
      ].join(' · '),
      file: null,
    }));
  const { items, favorites, actions, now } = props;
  return items.map((item) => ({
    key: item.path,
    name: item.name,
    open: () => actions.open(item),
    thumbnail: <LibraryThumbnail item={item} preview={preview} />,
    meta: metaOf(item, now),
    file: { item, actions, favorite: favorites.includes(item.path) },
  }));
}

export function LibraryList(props: LibraryItemsProps) {
  return (
    <ul
      aria-label={i18nT('library.information_list')}
      className="overflow-hidden rounded-card bg-surface shadow-card in-data-wallpaper:wallpaper-panel"
    >
      {entries(props, false).map(({ key, name, open, thumbnail, meta, file }) => (
        <li
          className="group flex min-h-row-comfy items-center gap-3 border-b border-line px-3 py-2 transition-colors duration-base last:border-0 hover:bg-hover"
          key={key}
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
            onClick={open}
            title={name}
            type="button"
          >
            <span className="flex size-control-md shrink-0 items-center justify-center overflow-hidden rounded-chip bg-inset in-data-wallpaper:bg-field">
              {thumbnail}
            </span>
            <span className="grid min-w-0">
              <span className="truncate text-ui-body text-ink">{name}</span>
              <span className="truncate text-ui-subhead text-ink-2 tabular-nums">{meta}</span>
            </span>
          </button>
          {file && (
            <>
              <button
                className="hidden w-1/4 min-w-0 items-center gap-1.5 text-ui-callout text-ink-2 hover:text-ink md:flex"
                onClick={() => file.actions.openChat(file.item)}
                title={i18nT('library.open_conversation', {
                  value0: file.item.sessionTitle,
                })}
                type="button"
              >
                <ChatBubbleLeftIcon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{file.item.sessionTitle}</span>
              </button>
              <span className="flex size-4 shrink-0">{file.favorite && <FavoriteMark />}</span>
              <LibraryItemMenu {...file} className={revealOnHover} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function LibraryGrid(props: LibraryItemsProps) {
  return (
    <ul
      aria-label={i18nT('library.information_list')}
      className="grid grid-cols-2 gap-app-gap @xl:grid-cols-3 @3xl:grid-cols-4"
    >
      {entries(props, true).map(({ key, name, open, thumbnail, meta, file }) => (
        <li className="group relative min-w-0" key={key}>
          <button
            className="grid w-full gap-2 rounded-card text-left"
            onClick={open}
            title={name}
            type="button"
          >
            <span className="block aspect-4/3 overflow-hidden rounded-card bg-inset shadow-hairline transition-opacity duration-base group-hover:opacity-90 in-data-wallpaper:wallpaper-panel">
              {thumbnail}
            </span>
            <span className="grid min-w-0 px-1">
              <span className="truncate text-ui-body text-ink">{name}</span>
              {file ? (
                <span className="flex min-w-0 items-center gap-1 text-ui-subhead text-ink-2">
                  <ChatBubbleLeftIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">{file.item.sessionTitle}</span>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 tabular-nums">
                    {modifiedLabel(file.item.modifiedAt, props.now)}
                  </span>
                </span>
              ) : (
                <span className="truncate text-ui-subhead text-ink-2 tabular-nums">{meta}</span>
              )}
            </span>
          </button>
          {file?.favorite && (
            <span className="glass pointer-events-none absolute top-2 left-2 flex size-control-xs items-center justify-center rounded-control">
              <FavoriteMark />
            </span>
          )}
          {file && (
            <LibraryItemMenu
              {...file}
              className={`glass absolute top-2 right-2 ${revealOnHover}`}
            />
          )}
        </li>
      ))}
    </ul>
  );
}
