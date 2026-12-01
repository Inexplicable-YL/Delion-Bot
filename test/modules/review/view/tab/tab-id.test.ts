import { describe, expect, it } from 'vitest';
import {
  parseReviewTabId,
  reviewTabId,
  timelineEntryName,
  timelineReviewSides,
  timelineSnapshotTitle,
} from '../../../../../src/modules/review/view/tab/tab-id';

const sessionId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4d';
const turnId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4e';
const path = 'src/main/agent/session.ts';
const userSource = { kind: 'user' } as const;

describe('reviewTabId / parseReviewTabId', () => {
  it('轮次变体往返无损：路径段含冒号（Windows 盘符）也能解析', () => {
    const windowsPath = 'E:\\Zhixi\\Documents\\Delion Bot\\workspace\\Test\\quicksort.py';
    const tabId = reviewTabId({ kind: 'turn', sessionId, turnId, path: windowsPath });
    expect(parseReviewTabId(tabId)).toEqual({
      kind: 'turn',
      sessionId,
      turnId,
      path: windowsPath,
    });
  });

  it('未提交改动变体往返无损，与轮次变体无歧义', () => {
    const tabId = reviewTabId({ kind: 'uncommitted', projectId: sessionId, path });
    expect(tabId).toBe(`review:${sessionId}:uncommitted:${path}`);
    expect(parseReviewTabId(tabId)).toEqual({ kind: 'uncommitted', projectId: sessionId, path });
    expect(parseReviewTabId(reviewTabId({ kind: 'turn', sessionId, turnId, path }))).toEqual({
      kind: 'turn',
      sessionId,
      turnId,
      path,
    });
  });

  it('非法载荷返回 null', () => {
    expect(parseReviewTabId('review:')).toBeNull();
    expect(parseReviewTabId('review:short:path')).toBeNull();
    expect(parseReviewTabId('review:uncommitted')).toBeNull();
    expect(parseReviewTabId(`${sessionId}:${turnId}:${path}`)).toBeNull();
  });

  it('历史快照及与文件或另一快照的比较都能往返解析', () => {
    const event = 'a'.repeat(40);
    const other = 'b'.repeat(40);
    const targets = [
      { kind: 'snapshot', sessionId, path, eventId: event },
      { kind: 'comparison', sessionId, path, fromEventId: event, toEventId: null },
      { kind: 'comparison', sessionId, path, fromEventId: event, toEventId: other },
    ] as const;
    for (const target of targets) expect(parseReviewTabId(reviewTabId(target))).toEqual(target);
  });

  it('项目时间线的本地版本、跨来源比较和 Git 提交都能往返解析', () => {
    const event = 'a'.repeat(40);
    const hash = 'c'.repeat(40);
    const file = 'D:\\code\\demo\\src\\a:b.ts';
    const targets = [
      {
        kind: 'project-version',
        projectId: sessionId,
        path: file,
        fromEventId: event,
        toEventId: event,
      },
      { kind: 'project-snapshot', projectId: sessionId, path: file, eventId: event },
      {
        kind: 'project-comparison',
        projectId: sessionId,
        path: file,
        from: { kind: 'git', hash },
        to: null,
      },
      {
        kind: 'project-comparison',
        projectId: sessionId,
        path: file,
        from: { kind: 'local', eventId: event },
        to: { kind: 'git', hash },
      },
      {
        kind: 'commit-file',
        projectId: sessionId,
        hash,
        oldPath: 'old:name.ts',
        file,
        path: 'src/a.ts',
      },
      { kind: 'commit-file', projectId: sessionId, hash, path: 'src/a.ts' },
      { kind: 'commit', projectId: sessionId, hash },
    ] as const;
    for (const target of targets) expect(parseReviewTabId(reviewTabId(target))).toEqual(target);
  });
});

it('时间线标题只省略最新快照的保存时间，并使用前一快照标注左侧', () => {
  const entries = [
    {
      fromEventId: 'latest',
      toEventId: 'latest',
      at: '2026-11-29T02:00:00',
      status: 'modified',
      source: userSource,
    },
    {
      fromEventId: 'older',
      toEventId: 'older',
      at: '2026-11-29T01:43:00',
      status: 'modified',
      source: { ...userSource, operation: 'move' },
    },
    {
      fromEventId: 'first',
      toEventId: 'first',
      at: '2026-11-29T01:35:00',
      status: 'added',
      source: userSource,
      name: '初稿',
    },
  ] as const;
  expect(
    timelineReviewSides('DESIGN.md', { fromEventId: 'latest', toEventId: 'latest' }, entries),
  ).toEqual(['DESIGN.md (已移动文件 • 2026年11月29日 01:43)', 'DESIGN.md']);
  expect(
    timelineReviewSides('DESIGN.md', { fromEventId: 'older', toEventId: 'older' }, entries),
  ).toEqual([
    'DESIGN.md (初稿 • 2026年11月29日 01:35)',
    'DESIGN.md (已移动文件 • 2026年11月29日 01:43)',
  ]);
});

it('按实际操作命名，Agent 归属不进入快照标题', () => {
  for (const [operation, title] of [
    ['workspace', '工作区更改'],
    ['rename', '文件重命名'],
    ['move', '已移动文件'],
    ['undo-redo', '撤销/重做'],
  ] as const) {
    expect(timelineEntryName({ source: { kind: 'user', operation } })).toBe(title);
  }
  expect(timelineEntryName({ source: { kind: 'restore' } })).toBe('已还原文件');
  expect(
    timelineSnapshotTitle('a.md', {
      at: '2026-11-29T01:43:00',
      source: { kind: 'agent', sessionId, title: null },
    }),
  ).toBe('a.md (已保存文件 • 2026年11月29日 01:43)');
});
