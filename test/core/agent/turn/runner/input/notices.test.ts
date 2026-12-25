import { it, expect, vi } from 'vitest';
import type { TaskNotice } from '../../../../../../src/core/agent/tasks/tasks';
import {
  NoticeDelivery,
  distinctNotices,
  enqueueNotice,
} from '../../../../../../src/core/agent/turn/runner/input/notices';
function notice(id = 'r'): TaskNotice {
  return { text: 'message', details: { taskId: 'task', noticeId: id } as TaskNotice['details'] };
}
it('coalesces duplicate deliveries for one session but keeps newer notices separate', async () => {
  const pending = Promise.withResolvers<void>();
  const delivery = new NoticeDelivery();
  const send = vi.fn(async () => pending.promise);
  const first = delivery.deliver('a', notice(), false, send);
  const second = delivery.deliver('a', notice(), true, send);
  const next = delivery.deliver('a', notice('next'), true, send);
  const other = delivery.deliver('b', notice(), true, send);
  expect(first).toBe(second);
  pending.resolve();
  await Promise.all([first, next, other]);
  expect(send).toHaveBeenCalledTimes(3);
});
it('drops delivery collected during an idle wait and retries unacknowledged failures', async () => {
  const delivery = new NoticeDelivery();
  const item = notice();
  const send = vi.fn();
  const queued = delivery.deliver('a', item, true, send);
  item.collected = true;
  await queued;
  expect(send).not.toHaveBeenCalled();
  item.collected = false;
  send.mockRejectedValueOnce(Error('storage'));
  await expect(delivery.deliver('a', item, true, send)).rejects.toThrow('storage');
  await delivery.deliver('a', item, false, async (_, scope) => {
    expect(scope.current()).toBe(true);
    delivery.acknowledge('a', item.details);
    expect(scope.current()).toBe(false);
  });
  await delivery.deliver('a', item, true, send);
  expect(send).toHaveBeenCalledOnce();
});
it('preserves notice order and never requeues an acknowledged result', () => {
  const items: TaskNotice[] = [];
  const first = notice();
  expect(enqueueNotice(items, first)).toBe(true);
  expect(enqueueNotice(items, notice())).toBe(false);
  const next = notice('next');
  enqueueNotice(items, next);
  expect(distinctNotices([...items, ...items])).toEqual([first, next]);
  first.notified = true;
  expect(distinctNotices(items)).toEqual([next]);
});
