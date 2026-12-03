import { describe, expect, it } from 'vitest';
import {
  sessionShare,
  shareEntriesWithChildren,
} from '../../../../src/app/renderer/workbench/share-library';

const alpha = '11111111-1111-4111-8111-111111111111';
const beta = '22222222-2222-4222-8222-222222222222';
const directory = '/data/Delion Bot';
const root = `${directory}/chat-share/${alpha}`;

function share(focusedTab: string | null, title = '周报') {
  return sessionShare({ directory, sessionId: alpha, title, focusedTab, loaded: [] });
}

describe('资料侧栏只显示所属会话的共享目录', () => {
  it('以会话共享目录为根，用会话标题命名，不暴露 id', () => {
    const shown = share(`chat:${alpha}`);
    expect(shown.rootId).toBe(root);
    expect(shown.title).toBe('周报');
    expect(shown.selectedId).toBeNull();
    expect(shown.expandedIds).toEqual([root]);
  });

  it('聚焦本会话的共享文件时展开所在目录并选中文件', () => {
    const file = `${root}/资料/报告.md`;
    const shown = share(`document:${file}`);
    expect(shown.selectedId).toBe(file);
    expect(shown.expandedIds).toEqual([root, `${root}/资料`]);
  });

  it('其他会话的共享文件不会进入本会话的目录', () => {
    const shown = share(`document:${directory}/chat-share/${beta}/报告.md`);
    expect(shown.selectedId).toBeNull();
    expect(shown.entries.some((entry) => entry.path?.includes(beta))).toBe(false);
  });

  it('会话重命名只改显示名，不改共享路径', () => {
    expect(share(null, '三月周报')).toMatchObject({ rootId: root, title: '三月周报' });
  });

  it('已加载的文件挂在共享根下，不带出 workspace', () => {
    const shown = share(null);
    const child = {
      id: `${root}/报告.md`,
      parentId: root,
      name: '报告.md',
      kind: 'file' as const,
      path: `${root}/报告.md`,
      updatedAt: '',
    };
    const stray = {
      id: `${directory}/workspace/旧笔记.md`,
      parentId: null,
      name: '旧笔记.md',
      kind: 'file' as const,
      updatedAt: '',
    };
    expect(
      shareEntriesWithChildren(shown.entries, [stray, child]).map((entry) => entry.name),
    ).toEqual(['周报', '报告.md']);
  });
});
