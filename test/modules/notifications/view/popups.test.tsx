// @vitest-environment jsdom
import { setLocale, t } from '../../../../src/core/protocol/i18n';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BellIcon } from '@heroicons/react/24/outline';
import {
  NotificationPopups,
  POPUP_DISMISS_MS,
} from '../../../../src/modules/notifications/view/NotificationPopups';

const { markRead, notices } = vi.hoisted(() => ({
  markRead: vi.fn(async () => undefined),
  notices: {
    snoozedUntil: null as string | null,
    items: [] as Array<{
      id: string;
      source: string;
      target: { page: 'chat'; sessionId: string; projectId: null };
      titleKey: string;
      body: string;
      readAt: null;
    }>,
  },
}));
vi.mock('../../../../src/modules/notifications/view/use-notifications', () => ({
  notificationsClient: { markRead },
  notifyFailure: vi.fn(),
  openNotification: vi.fn(),
  useNotificationState: () => ({ data: notices }),
}));

const kinds = {
  chat: { label: '审批和提问', icon: BellIcon, actionable: true },
  run: { label: '对话', icon: BellIcon },
};
const notice = (id: string, source: string, sessionId: string) => ({
  id,
  source,
  target: { page: 'chat' as const, sessionId, projectId: null },
  titleKey: id,
  body: '会话',
  readAt: null,
});

let arrive: (payload: unknown) => void = () => {};
let container: HTMLDivElement;
let root: Root;
const readSession = vi.fn(async () => undefined);
const focus = vi.spyOn(document, 'hasFocus');

function render() {
  act(() =>
    root.render(
      <NotificationPopups
        activeTaskId={undefined}
        activeSessionId="current"
        navigate={() => true}
        inCenter={false}
        kinds={kinds}
        readSession={readSession}
      />,
    ),
  );
}
const shown = () =>
  [...container.querySelectorAll('[role="group"]')].map((node) => node.getAttribute('aria-label'));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('nisyro', {
    bridge: {
      subscribe: (_: string, listener: typeof arrive) => {
        arrive = listener;
        return () => {};
      },
    },
  });
  focus.mockReturnValue(true);
  notices.snoozedUntil = null;
  notices.items = [];
  markRead.mockClear();
  readSession.mockClear();
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  setLocale('zh-CN');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('按显示时的语言翻译缓存通知的标题，保留会话原文', () => {
  const titleKey = 'settings.task_failed';
  notices.items = [{ ...notice('failed', 'run', 'other'), titleKey, body: '任务完成' }];
  setLocale('en-US');
  render();
  act(() => arrive({ ...notices.items[0], muted: false }));
  expect(shown()).toEqual([t(titleKey)]);
  expect(container.textContent).toContain(notices.items[0]!.body);
});

it('失焦时当前会话的通知保留未读，聚焦后再读；其他会话照常弹出，关闭不标已读', () => {
  focus.mockReturnValue(false);
  notices.items = [notice('mine', 'run', 'current'), notice('other', 'run', 'other')];
  render();
  act(() => arrive({ ...notices.items[0], muted: false }));
  act(() => arrive({ ...notices.items[1], muted: false }));
  expect(markRead).not.toHaveBeenCalled();
  expect(readSession).not.toHaveBeenCalled();
  expect(shown()).toEqual(['other']);
  focus.mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(readSession).toHaveBeenCalledWith('current');
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="关闭通知"]')!.click());
  expect(shown()).toEqual([]);
  expect(markRead).not.toHaveBeenCalled();
  act(() => arrive({ ...notices.items[0], muted: false }));
  expect(markRead).toHaveBeenCalledWith('mine');
});

it('普通提醒到时自动收起，审批和提问留到处理', () => {
  vi.useFakeTimers();
  notices.items = [notice('approval', 'chat', 'a'), notice('done', 'run', 'b')];
  render();
  act(() => arrive({ ...notices.items[0], muted: false }));
  act(() => arrive({ ...notices.items[1], muted: false }));
  expect(shown()).toEqual(['approval', 'done']);
  act(() => {
    vi.advanceTimersByTime(POPUP_DISMISS_MS);
  });
  expect(shown()).toEqual(['approval']);
});

it('暂停通知时只弹出审批和提问', () => {
  notices.snoozedUntil = '2999-01-01T00:00:00.000Z';
  notices.items = [notice('approval', 'chat', 'a'), notice('done', 'run', 'b')];
  render();
  act(() => arrive({ ...notices.items[0], muted: true }));
  act(() => arrive({ ...notices.items[1], muted: true }));
  expect(shown()).toEqual(['approval']);
});
