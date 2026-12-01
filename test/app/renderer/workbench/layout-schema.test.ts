import { describe, expect, it } from 'vitest';
import type { GroupNode, LayoutNode } from '../../../../src/modules/workspace/contract';
import {
  countNodes,
  createDefaultLayout,
  parseWorkbenchLayout,
  walkGroups,
} from '../../../../src/app/renderer/workbench/layout-schema';

const group = (id: string, tabs: string[] = [], active: string | null = null): GroupNode => ({
  type: 'group',
  id,
  tabs: tabs as GroupNode['tabs'],
  active: active as GroupNode['active'],
});
const split = (children: LayoutNode[], ratio = 0.5): LayoutNode => ({
  type: 'split',
  orientation: 'vertical',
  ratio,
  children,
});

describe('布局 schema 校验', () => {
  it('接受合法布局', () => {
    const layout = createDefaultLayout();
    expect(parseWorkbenchLayout(layout)).toEqual(layout);
  });

  it('拒绝组内重复标签', () => {
    const layout = { root: group('a', ['document:1', 'document:1']), focus: 'a', maximized: null };
    expect(parseWorkbenchLayout(layout)).toBeNull();
  });

  it('拒绝非法 TabId 与越界 ratio', () => {
    expect(
      parseWorkbenchLayout({ root: group('a', ['unknown:1']), focus: 'a', maximized: null }),
    ).toBeNull();
    expect(
      parseWorkbenchLayout({ root: group('a', ['document:']), focus: 'a', maximized: null }),
    ).toBeNull();
    expect(
      parseWorkbenchLayout({
        root: split([group('a'), group('b')], 0.01),
        focus: 'a',
        maximized: null,
      }),
    ).toBeNull();
    expect(
      parseWorkbenchLayout({
        root: split([group('a'), group('b')], 0.99),
        focus: 'a',
        maximized: null,
      }),
    ).toBeNull();
  });

  it('拒绝活动标签不在组内', () => {
    const layout = { root: group('a', ['document:1'], 'document:2'), focus: 'a', maximized: null };
    expect(parseWorkbenchLayout(layout)).toBeNull();
  });

  it('拒绝焦点/最大化指向不存在的组', () => {
    const root = group('a');
    expect(parseWorkbenchLayout({ root, focus: 'missing', maximized: null })).toBeNull();
    expect(parseWorkbenchLayout({ root, focus: 'a', maximized: 'missing' })).toBeNull();
  });

  it('拒绝超过节点数上限的树', () => {
    let deep: LayoutNode = group('leaf');
    for (let i = 0; i < 16; i += 1) deep = split([deep, group(`sib${i}`)]);
    expect(countNodes(deep)).toBeGreaterThan(31);
    expect(parseWorkbenchLayout({ root: deep, focus: 'leaf', maximized: null })).toBeNull();
  });

  it('接受 pinned 字段并在载入时归一：排序、去重、过滤失效引用', () => {
    const parsed = parseWorkbenchLayout({
      root: {
        type: 'group',
        id: 'a',
        tabs: ['document:b', 'document:a', 'document:c'],
        active: 'document:c',
        pinned: ['document:a', 'document:gone', 'document:a'],
      },
      focus: 'a',
      maximized: null,
    });
    expect(parsed?.root).toEqual({
      type: 'group',
      id: 'a',
      tabs: ['document:a', 'document:b', 'document:c'],
      active: 'document:c',
      pinned: ['document:a'],
    });
  });
});

describe('载入旧布局：笔记与预览标签归一为 document', () => {
  it('把 note:/preview: 改写成 document:，位置、活动标签与保留状态不变', () => {
    const parsed = parseWorkbenchLayout({
      root: {
        type: 'group',
        id: 'a',
        tabs: ['note:file-1', 'preview:file-2', 'chat:s1'],
        active: 'preview:file-2',
        pinned: ['note:file-1'],
        preview: 'preview:file-2',
      },
      focus: 'a',
      maximized: null,
    });
    expect(parsed?.root).toEqual({
      type: 'group',
      id: 'a',
      tabs: ['document:file-1', 'document:file-2', 'chat:s1'],
      active: 'document:file-2',
      pinned: ['document:file-1'],
      preview: 'document:file-2',
    });
  });

  it('同一文件曾被两种 kind 打开时只留一个标签', () => {
    const parsed = parseWorkbenchLayout({
      root: { type: 'group', id: 'a', tabs: ['note:x', 'preview:x'], active: 'preview:x' },
      focus: 'a',
      maximized: null,
    });
    expect(parsed?.root).toMatchObject({ tabs: ['document:x'], active: 'document:x' });
  });

  it('分屏里每一组都会改写', () => {
    const parsed = parseWorkbenchLayout({
      root: split([group('a', ['note:1']), group('b', ['preview:2'])]),
      focus: 'a',
      maximized: null,
    });
    expect(walkGroups(parsed!.root).flatMap((item) => item.tabs)).toEqual([
      'document:1',
      'document:2',
    ]);
  });

  it('仍然拒绝无法识别的 kind', () => {
    expect(
      parseWorkbenchLayout({ root: group('a', ['unknown:1']), focus: 'a', maximized: null }),
    ).toBeNull();
  });

  it('迁移后的布局再次载入保持不变', () => {
    const first = parseWorkbenchLayout({
      root: {
        type: 'group',
        id: 'a',
        tabs: ['note:1', 'preview:2', 'chat:s1'],
        active: 'preview:2',
        pinned: ['note:1'],
        preview: 'preview:2',
      },
      focus: 'a',
      maximized: null,
    });
    expect(first).not.toBeNull();
    expect(parseWorkbenchLayout(first)).toEqual(first);
  });
});
