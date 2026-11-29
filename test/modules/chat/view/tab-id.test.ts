import { describe, expect, it } from 'vitest';
import {
  parseReviewTabId,
  reviewTabId,
  timelineReviewSides,
} from '../../../../src/modules/chat/view/review/tab-id';

const sessionId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4d';
const turnId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4e';
const path = 'src/main/agent/session.ts';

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
});

it('时间线标题只省略最新快照的保存时间，并使用前一快照标注左侧', () => {
  const entries = [
    { fromEventId: 'latest', toEventId: 'latest', at: '2026-11-29T02:00:00', status: 'modified' },
    { fromEventId: 'older', toEventId: 'older', at: '2026-11-29T01:43:00', status: 'modified' },
    { fromEventId: 'first', toEventId: 'first', at: '2026-11-29T01:35:00', status: 'added' },
  ] as const;
  expect(
    timelineReviewSides('DESIGN.md', { fromEventId: 'latest', toEventId: 'latest' }, entries),
  ).toEqual(['DESIGN.md (已保存文件 • 2026年11月29日 01:43)', 'DESIGN.md']);
  expect(
    timelineReviewSides('DESIGN.md', { fromEventId: 'older', toEventId: 'older' }, entries),
  ).toEqual([
    'DESIGN.md (已保存文件 • 2026年11月29日 01:35)',
    'DESIGN.md (已保存文件 • 2026年11月29日 01:43)',
  ]);
});
