import { describe, expect, it } from 'vitest';
import type { LibraryItem } from '../../../../src/modules/library/contract';
import {
  filterLibrary,
  modifiedLabel,
  noteFileName,
} from '../../../../src/modules/library/view/library-filter';

const item = (name: string, patch: Partial<LibraryItem> = {}): LibraryItem => ({
  path: `/s/${name}`,
  name,
  folder: '',
  size: 1,
  modifiedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  source: 'share',
  sessionId: 's',
  sessionTitle: '周报',
  ...patch,
});

describe('filterLibrary', () => {
  const items = [
    item('plan.md', { size: 30, modifiedAt: '2026-12-03T00:00:00.000Z' }),
    item('chart.png', { source: 'reply', size: 10 }),
    item('data.xlsx', { source: 'upload', sessionTitle: '预算', size: 20 }),
    item('page.html', { modifiedAt: '2026-11-01T00:00:00.000Z' }),
  ];
  const all = { tab: 'all', source: 'all', query: '', sort: 'modified', favorites: [] } as const;
  const names = (result: LibraryItem[]) => result.map((entry) => entry.name);

  it('narrows by type tab, source, favorites and a name or chat title search', () => {
    expect(names(filterLibrary(items, { ...all, tab: 'image' }))).toEqual(['chart.png']);
    expect(names(filterLibrary(items, { ...all, tab: 'sheet' }))).toEqual(['data.xlsx']);
    expect(names(filterLibrary(items, { ...all, source: 'upload' }))).toEqual(['data.xlsx']);
    expect(names(filterLibrary(items, { ...all, source: 'share' }))).toEqual([
      'plan.md',
      'chart.png',
      'page.html',
    ]);
    expect(names(filterLibrary(items, { ...all, source: 'share', tab: 'image' }))).toEqual([
      'chart.png',
    ]);
    expect(
      names(filterLibrary(items, { ...all, tab: 'favorite', favorites: ['/s/page.html'] })),
    ).toEqual(['page.html']);
    expect(names(filterLibrary(items, { ...all, query: '预算' }))).toEqual(['data.xlsx']);
  });

  it('never sorts local html files into the website tab, which lists registered sites only', () => {
    expect(filterLibrary(items, { ...all, tab: 'web' })).toEqual([]);
    expect(names(filterLibrary(items, { ...all, tab: 'document' }))).not.toContain('page.html');
    expect(names(filterLibrary(items, all))).toContain('page.html');
  });

  it('sorts by recency, name or size', () => {
    expect(names(filterLibrary(items, all))).toEqual([
      'plan.md',
      'chart.png',
      'data.xlsx',
      'page.html',
    ]);
    expect(names(filterLibrary(items, { ...all, sort: 'size' }))[0]).toBe('plan.md');
    expect(names(filterLibrary(items, { ...all, sort: 'name' }))[0]).toBe('chart.png');
  });
});

it('labels modification time relative to now', () => {
  const now = new Date(2026, 11, 4, 15, 0).getTime();
  const at = (...parts: [number, number, number, number?]) =>
    new Date(parts[0], parts[1], parts[2], parts[3] ?? 0).toISOString();
  expect(modifiedLabel(at(2026, 11, 4, 12), now)).toBe('3 小时前');
  expect(modifiedLabel(at(2026, 11, 3, 23), now)).toBe('昨天');
  expect(modifiedLabel(at(2026, 11, 1, 9), now)).toBe('星期二');
  expect(modifiedLabel(at(2026, 10, 24), now)).toBe('11月24日');
  expect(modifiedLabel(at(2025, 10, 24), now)).toBe('2025年11月24日');
});

it('names new notes as markdown files', () => {
  expect(noteFileName(' 会议记录 ')).toBe('会议记录.md');
  expect(noteFileName('研究/草稿.markdown')).toBe('研究/草稿.markdown');
});
