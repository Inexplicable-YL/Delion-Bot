import { getLocale, t as i18nT } from '../../../core/protocol/i18n';
import { extensionOf, imageMimeOf } from '../../../core/protocol/files';
import type { LibraryItem, LibrarySource } from '../contract';

export const libraryTabs = [
  'all',
  'document',
  'image',
  'sheet',
  'slides',
  'web',
  'favorite',
] as const;
export type LibraryTab = (typeof libraryTabs)[number];

export const libraryTabLabels: Record<LibraryTab, string> = {
  all: 'library.all',
  document: 'library.documentation',
  image: 'library.image',
  sheet: 'library.table',
  slides: 'library.demo',
  web: 'library.website',
  favorite: 'library.collection',
};

export type LibrarySourceFilter = 'all' | Exclude<LibrarySource, 'reply'>;

export function librarySourceGroup(source: LibrarySource): Exclude<LibrarySource, 'reply'> {
  return source === 'reply' ? 'share' : source;
}

export const librarySourceLabels: Record<LibrarySourceFilter, string> = {
  all: 'library.all_sources',
  share: 'library.session_file',
  upload: 'library.upload_attachments',
};

export const librarySorts = ['modified', 'name', 'size'] as const;
export type LibrarySort = (typeof librarySorts)[number];

export const librarySortLabels: Record<LibrarySort, string> = {
  modified: 'library.recently_modified',
  name: 'library.name',
  size: 'library.size',
};

type FileKind = Exclude<LibraryTab, 'all' | 'favorite' | 'web'> | 'other';

const kindsByExtension: Record<string, FileKind> = Object.fromEntries([
  ...['.md', '.markdown', '.txt', '.pdf', '.doc', '.docx', '.rtf', '.odt'].map(
    (extension) => [extension, 'document'] as const,
  ),
  ...['.csv', '.tsv', '.xls', '.xlsx', '.ods'].map((extension) => [extension, 'sheet'] as const),
  ...['.ppt', '.pptx', '.key', '.odp'].map((extension) => [extension, 'slides'] as const),
]);

export function libraryKindOf(name: string): FileKind {
  if (imageMimeOf(name)) return 'image';
  return kindsByExtension[extensionOf(name)] ?? 'other';
}

export function filterLibrary(
  items: readonly LibraryItem[],
  options: {
    tab: LibraryTab;
    source: LibrarySourceFilter;
    query: string;
    sort: LibrarySort;
    favorites: readonly string[];
  },
): LibraryItem[] {
  const term = options.query.trim().toLocaleLowerCase();
  const favorites = new Set(options.favorites);
  const matches = items.filter(
    (item) =>
      (options.source === 'all' || librarySourceGroup(item.source) === options.source) &&
      options.tab !== 'web' &&
      (options.tab === 'all' ||
        (options.tab === 'favorite'
          ? favorites.has(item.path)
          : libraryKindOf(item.name) === options.tab)) &&
      (!term ||
        item.name.toLocaleLowerCase().includes(term) ||
        item.sessionTitle.toLocaleLowerCase().includes(term)),
  );
  const compare: Record<LibrarySort, (a: LibraryItem, b: LibraryItem) => number> = {
    modified: (a, b) => b.modifiedAt.localeCompare(a.modifiedAt),
    name: (a, b) => a.name.localeCompare(b.name, getLocale(), { numeric: true }),
    size: (a, b) => b.size - a.size,
  };
  return matches.toSorted(compare[options.sort]);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const weekdays = [
  'library.sunday',
  'library.monday',
  'library.tuesday',
  'library.wednesday',
  'library.thursday',
  'library.friday',
  'library.saturday',
];

export function modifiedLabel(iso: string, now: number): string {
  const date = new Date(iso);
  const elapsed = now - date.getTime();
  if (elapsed < MINUTE) return i18nT('library.just_now');
  if (elapsed < HOUR) return i18nT('library.minutes_ago', { value0: Math.floor(elapsed / MINUTE) });
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (date >= today) return i18nT('library.hours_ago', { value0: Math.floor(elapsed / HOUR) });
  const days = Math.ceil((today.getTime() - date.getTime()) / (24 * HOUR));
  if (days <= 1) return i18nT('library.yesterday');
  if (days < 7) return i18nT(weekdays[date.getDay()]!);
  const monthDay = i18nT('library.month_day', {
    value0: date.getMonth() + 1,
    value1: date.getDate(),
  });
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : i18nT('library.year', { value0: date.getFullYear(), value1: monthDay });
}

export function noteFileName(input: string): string {
  const name = input.trim();
  return /\.(?:md|markdown)$/i.test(name) ? name : `${name}.md`;
}
