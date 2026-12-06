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
  all: '全部',
  document: '文档',
  image: '图像',
  sheet: '表格',
  slides: '演示',
  web: '网页',
  favorite: '收藏',
};

export type LibrarySourceFilter = 'all' | Exclude<LibrarySource, 'reply'>;

export function librarySourceGroup(source: LibrarySource): Exclude<LibrarySource, 'reply'> {
  return source === 'reply' ? 'share' : source;
}

export const librarySourceLabels: Record<LibrarySourceFilter, string> = {
  all: '全部来源',
  share: '对话文件',
  upload: '上传附件',
};

export const librarySorts = ['modified', 'name', 'size'] as const;
export type LibrarySort = (typeof librarySorts)[number];

export const librarySortLabels: Record<LibrarySort, string> = {
  modified: '最近修改',
  name: '名称',
  size: '大小',
};

type FileKind = Exclude<LibraryTab, 'all' | 'favorite'> | 'other';

const kindsByExtension: Record<string, FileKind> = Object.fromEntries([
  ...['.md', '.markdown', '.txt', '.pdf', '.doc', '.docx', '.rtf', '.odt'].map(
    (extension) => [extension, 'document'] as const,
  ),
  ...['.csv', '.tsv', '.xls', '.xlsx', '.ods'].map((extension) => [extension, 'sheet'] as const),
  ...['.ppt', '.pptx', '.key', '.odp'].map((extension) => [extension, 'slides'] as const),
  ...['.html', '.htm'].map((extension) => [extension, 'web'] as const),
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
    name: (a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    size: (a, b) => b.size - a.size,
  };
  return matches.toSorted(compare[options.sort]);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function modifiedLabel(iso: string, now: number): string {
  const date = new Date(iso);
  const elapsed = now - date.getTime();
  if (elapsed < MINUTE) return '刚刚';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} 分钟前`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (date >= today) return `${Math.floor(elapsed / HOUR)} 小时前`;
  const days = Math.ceil((today.getTime() - date.getTime()) / (24 * HOUR));
  if (days <= 1) return '昨天';
  if (days < 7) return weekdays[date.getDay()]!;
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : `${date.getFullYear()}年${monthDay}`;
}

export function noteFileName(input: string): string {
  const name = input.trim();
  return /\.(?:md|markdown)$/i.test(name) ? name : `${name}.md`;
}
