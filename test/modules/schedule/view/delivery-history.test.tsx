// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  scheduleClient: {
    history: vi.fn(),
    session: vi.fn(),
  },
}));
vi.mock('../../../../src/modules/schedule/view/client', () => client);

import type { ScheduleDelivery } from '../../../../src/modules/schedule/contract';
import {
  DeliveryHistory,
  LinkedScheduleChat,
} from '../../../../src/modules/schedule/view/DeliveryHistory';

const delivery = (overrides: Partial<ScheduleDelivery> = {}): ScheduleDelivery => ({
  id: '11111111-1111-4111-8111-111111111111',
  scheduledAt: '2026-12-10T01:00:00.000Z',
  startedAt: '2026-12-10T01:00:00.000Z',
  deliveredAt: '2026-12-10T01:01:00.000Z',
  status: 'delivered',
  source: 'scheduled',
  session: {
    sessionId: '22222222-2222-4222-8222-222222222222',
    projectId: null,
    title: '日报会话',
  },
  error: null,
  reply: '今日汇总',
  ...overrides,
});

const render = async (element: ReactNode) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={queries}>{element}</QueryClientProvider>);
  });
  return {
    host,
    queries,
    close: async () => {
      await act(async () => root.unmount());
      queries.clear();
      host.remove();
      vi.unstubAllGlobals();
    },
  };
};

it('分页展示投递记录并能打开会话和加载更多', async () => {
  const navigate = vi.fn();
  client.scheduleClient.history.mockImplementation(async ({ offset }: { offset: number }) =>
    offset === 0
      ? {
          items: [
            delivery(),
            delivery({
              id: '33333333-3333-4333-8333-333333333333',
              status: 'failed',
              source: 'manual',
              session: null,
              deliveredAt: null,
              reply: null,
              error: '会话已归档',
            }),
          ],
          nextOffset: 2,
        }
      : {
          items: [delivery({ id: '44444444-4444-4444-8444-444444444444', reply: null })],
          nextOffset: null,
        },
  );
  const view = await render(<DeliveryHistory navigate={navigate} taskId={delivery().id} />);
  try {
    await vi.waitFor(() => expect(view.host.textContent).toContain('今日汇总'));
    expect(view.host.textContent).toContain('会话已归档');
    expect(client.scheduleClient.history).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 0 }),
    );
    const records = Array.from(view.host.querySelectorAll<HTMLButtonElement>('li button'));
    await act(async () => records[0]!.click());
    expect(navigate).toHaveBeenCalledWith({
      page: 'chat',
      projectId: null,
      sessionId: '22222222-2222-4222-8222-222222222222',
    });
    const more = Array.from(view.host.querySelectorAll('button')).find(
      (button) => button.textContent === '加载更多',
    )!;
    await act(async () => more.click());
    await vi.waitFor(() =>
      expect(client.scheduleClient.history).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 2 }),
      ),
    );
  } finally {
    await view.close();
  }
});

it('没有记录时显示空状态，读取失败时可重试', async () => {
  const navigate = vi.fn();
  client.scheduleClient.history.mockResolvedValueOnce({ items: [], nextOffset: null });
  const empty = await render(<DeliveryHistory navigate={navigate} taskId={delivery().id} />);
  try {
    await vi.waitFor(() => expect(empty.host.textContent).toContain('暂无运行记录'));
  } finally {
    await empty.close();
  }
  client.scheduleClient.history.mockRejectedValueOnce(new Error('读取失败'));
  const failed = await render(<DeliveryHistory navigate={navigate} taskId={delivery().id} />);
  try {
    await vi.waitFor(() => expect(failed.host.textContent).toContain('读取失败'));
    await act(async () =>
      Array.from(failed.host.querySelectorAll('button'))
        .find((button) => button.textContent === '重试')!
        .click(),
    );
    await vi.waitFor(() => expect(client.scheduleClient.history).toHaveBeenCalledTimes(3));
  } finally {
    await failed.close();
  }
});

it('任务绑定的会话可直接打开', async () => {
  const navigate = vi.fn();
  client.scheduleClient.session.mockResolvedValue({
    sessionId: '22222222-2222-4222-8222-222222222222',
    projectId: null,
    title: '日报会话',
  });
  const view = await render(
    <LinkedScheduleChat
      navigate={navigate}
      session={{
        sessionId: '22222222-2222-4222-8222-222222222222',
        projectId: null,
        title: '日报会话',
      }}
    />,
  );
  try {
    await vi.waitFor(() => expect(view.host.textContent).toContain('日报会话'));
    await vi.waitFor(() => expect(view.host.querySelector('button')!.disabled).toBe(false));
    await act(async () => view.host.querySelector('button')!.click());
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          page: 'chat',
          projectId: null,
          sessionId: '22222222-2222-4222-8222-222222222222',
        }),
      ),
    );
  } finally {
    await view.close();
  }
});
