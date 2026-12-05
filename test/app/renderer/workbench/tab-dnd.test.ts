import { describe, expect, it } from 'vitest';
import { encodeTabDrag, parseTabDrag } from '../../../../src/app/renderer/workbench/tab-dnd';

describe('parseTabDrag', () => {
  it('接受所有标签类型，拒绝未知类型', () => {
    for (const tabId of ['chat:s1', 'document:D:/a.md', 'review:r1', 'terminal:t1'] as const)
      expect(parseTabDrag(encodeTabDrag({ tabId, fromGroup: 'primary' }))).toEqual({
        tabId,
        fromGroup: 'primary',
      });
    expect(parseTabDrag(JSON.stringify({ tabId: 'note:x', fromGroup: 'primary' }))).toBeNull();
  });
});
