// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NotificationPopups } from '../../../../src/modules/notifications/view/NotificationPopups';

const { markRead, target } = vi.hoisted(() => ({
  markRead: vi.fn(async () => undefined),
  target: { page: 'chat', sessionId: 'other', projectId: null },
}));
vi.mock('../../../../src/modules/notifications/view/use-notifications', () => ({
  notificationsClient: { markRead },
  notifyFailure: vi.fn(),
  openNotification: vi.fn(),
  useNotificationState: () => ({
    data: { items: [{ id: 'notice', target, title: '任务', body: '会话', readAt: null }] },
  }),
}));

it('失焦时保留未读，聚焦后只读当前会话，关闭其他会话提醒不标已读', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let arrive: (payload: unknown) => void = () => {};
  vi.stubGlobal('delionBot', {
    bridge: {
      subscribe: (_: string, listener: typeof arrive) => {
        arrive = listener;
        return () => {};
      },
    },
  });
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const readSession = vi.fn(async () => undefined);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <NotificationPopups
          activeTaskId={undefined}
          activeSessionId="current"
          navigate={() => true}
          inCenter={false}
          readSession={readSession}
        />,
      ),
    );
    const event = { id: 'notice', target, muted: false };
    act(() => arrive(event));
    expect(readSession).not.toHaveBeenCalled();
    expect(container.querySelector('button')).toBeNull();
    focus.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(readSession).toHaveBeenCalledWith('current');
    act(() => arrive(event));
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label]')!.click());
    expect(container.querySelector('button')).toBeNull();
    expect(markRead).not.toHaveBeenCalled();
    act(() => arrive({ ...event, target: { ...target, sessionId: 'current' } }));
    expect(markRead).toHaveBeenCalledWith('notice');
  } finally {
    act(() => root.unmount());
    focus.mockRestore();
    vi.unstubAllGlobals();
  }
});
