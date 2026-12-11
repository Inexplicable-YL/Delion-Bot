// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ScheduleTask } from '../../../../src/modules/schedule/contract';
import { ScheduleCalendar } from '../../../../src/modules/schedule/view/ScheduleCalendar';
import { localTimeZone } from '../../../../src/modules/schedule/view/schedule-format';

const task = (overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  id: '11111111-1111-4111-8111-111111111111',
  revision: 0,
  enabled: true,
  nextAt: '2026-12-10T01:00:00.000Z',
  session: null,
  lastDelivery: null,
  running: false,
  updatedAt: '2026-12-10T00:00:00.000Z',
  title: '日报',
  prompt: '总结今天',
  timing: {
    frequency: 'daily',
    start: '2026-12-10T09:00',
    timeZone: localTimeZone,
    interval: 1,
    weekdays: [],
    monthDay: 10,
  },
  target: { kind: 'reused', projectId: null },
  color: 'slate',
  permission: null,
  ...overrides,
});

it('月视图展示每天的运行并提供创建入口', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  const onCreate = vi.fn();
  const daily = task();
  const weekly = task({ id: '22222222-2222-4222-8222-222222222222', title: '周报' });
  try {
    await act(async () => {
      root.render(
        <ScheduleCalendar
          month={new Date(2026, 11, 1)}
          runs={[
            {
              id: daily.id,
              firstAt: '2026-12-10T01:00:00.000Z',
              lastAt: '2026-12-10T01:00:00.000Z',
            },
            {
              id: weekly.id,
              firstAt: '2026-12-10T02:00:00.000Z',
              lastAt: '2026-12-10T02:00:00.000Z',
            },
          ]}
          onCreate={onCreate}
          onOpenTask={onOpen}
          sort="default"
          tasks={[daily, weekly]}
        />,
      );
    });
    expect(host.querySelectorAll('time')).toHaveLength(35);
    const chip = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('日报'),
    )!;
    await act(async () => chip.click());
    expect(onOpen).toHaveBeenCalledWith(daily);
    const create = Array.from(host.querySelectorAll('button')).find((button) =>
      button.getAttribute('aria-label')?.startsWith('在 '),
    )!;
    await act(async () => create.click());
    expect(onCreate).toHaveBeenCalledWith(expect.any(Date));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
