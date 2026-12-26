// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FeedbackItem } from '../../../../../src/modules/chat/contract';

const invokeMock = vi.hoisted(() => {
  const fn = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  Object.defineProperty(window, 'nisyro', {
    configurable: true,
    value: {
      bridge: { invoke: fn, subscribe: () => () => {} },
    },
  });
  return fn;
});

const toastMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../../src/ui/Toast', () => ({
  showToast: toastMock,
}));

const sampleItem: FeedbackItem = {
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: '2026-12-26T12:00:00Z',
  updatedAt: '2026-12-26T12:00:00Z',
  sessionId: '00000000-0000-4000-8000-000000000001',
  sessionTitle: 'Demo',
  description: 'App froze on export',
  turnCount: 8,
  imageCount: 2,
  rawSize: 4000,
  totalSize: 1200,
  totalChunks: 4,
  ackedChunks: 1,
  status: 'uploading',
  lastError: 'internal_socket_reset',
  receiptId: 'FB-SECRET-123',
  acceptedAt: '',
};

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  toastMock.mockReset();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (channel: unknown) => {
    if (channel === 'chat:feedbackList') return [];
    if (channel === 'chat:feedbackSubmit') return sampleItem;
    return undefined;
  });
});

import { FeedbackDialog } from '../../../../../src/modules/chat/view/feedback/FeedbackDialog';
import { useFeedbackStore } from '../../../../../src/modules/chat/view/feedback/feedback-store';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  useFeedbackStore.setState({ items: [], loaded: false });
  await act(async () => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

it('shows official notice without internal details, submits and closes dialog', async () => {
  const onOpenChange = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={onOpenChange}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const text = document.body.textContent ?? '';
  expect(text).toContain('提交反馈时会附带当前会话的相关上下文信息，仅用于问题排查与产品改进。');
  expect(text).not.toContain('8 轮');
  expect(text).not.toContain('脱敏');
  expect(text).toContain('0 / 1000');
  expect(text).toContain('0/6');

  const textarea = document.querySelector('#feedback-description') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(textarea, 'App froze on export');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.body.textContent).toContain('19 / 1000');

  const form = document.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(invokeMock).toHaveBeenCalledWith(
    'chat:feedbackSubmit',
    expect.objectContaining({ description: 'App froze on export' }),
  );
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(toastMock).toHaveBeenCalledTimes(1);
  expect(toastMock).toHaveBeenCalledWith({
    variant: 'success',
    title: '感谢你的反馈',
  });
});

it('hides chunk counts, receipt IDs, turn counts, and raw errors in My Feedback', async () => {
  invokeMock.mockImplementation(async (channel: unknown) => {
    if (channel === 'chat:feedbackList') return [sampleItem];
    return undefined;
  });
  useFeedbackStore.setState({ items: [sampleItem], loaded: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={() => {}}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const historyButton = Array.from(document.querySelectorAll('button')).find((btn) =>
    btn.textContent?.includes('我的反馈'),
  )!;
  await act(async () => {
    historyButton.click();
  });

  const text = document.body.textContent ?? '';
  expect(text).toContain('App froze on export');
  expect(text).toContain('提交中');
  expect(text).not.toContain('1/4');
  expect(text).not.toContain('FB-SECRET-123');
  expect(text).not.toContain('internal_socket_reset');
  expect(text).not.toContain('8 轮');
  expect(text).not.toContain('2 张');
});

it('shows a single inline error for invalid images without popping toasts', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={() => {}}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const bad1 = new File(['bad'], 'a.txt', { type: 'text/plain' });
  const bad2 = new File(['bad'], 'b.svg', { type: 'image/svg+xml' });
  Object.defineProperty(input, 'files', { value: [bad1, bad2], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  expect(toastMock).not.toHaveBeenCalled();
  const alerts = document.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toContain('PNG');
});

it('closes the form without inline error when submit rejects and records failed status in My Feedback', async () => {
  invokeMock.mockImplementation(async (channel: unknown) => {
    if (channel === 'chat:feedbackList') return [];
    if (channel === 'chat:feedbackSubmit') throw new Error('ipc_failed');
    return undefined;
  });
  const onOpenChange = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={onOpenChange}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const textarea = document.querySelector('#feedback-description') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(textarea, 'Offline feedback');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = document.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(toastMock).not.toHaveBeenCalled();
  const recorded = useFeedbackStore.getState().items;
  expect(recorded).toHaveLength(1);
  expect(recorded[0]?.description).toBe('Offline feedback');
  expect(recorded[0]?.status).toBe('failed');
});

it('renders empty state inside a Card in My Feedback', async () => {
  invokeMock.mockImplementation(async (channel: unknown) => {
    if (channel === 'chat:feedbackList') return [];
    return undefined;
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={() => {}}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const historyButton = Array.from(document.querySelectorAll('button')).find((btn) =>
    btn.textContent?.includes('我的反馈'),
  )!;
  await act(async () => {
    historyButton.click();
  });

  const card = document.querySelector('[data-slot="card"]');
  expect(card).not.toBeNull();
  const emptyState = card?.querySelector('[data-slot="empty-state"]');
  expect(emptyState).not.toBeNull();
  expect(emptyState?.textContent).toContain('暂无反馈记录');
});

it('renders divided history list with status styling, expandable description, retry, and delete', async () => {
  const failedItem: FeedbackItem = {
    ...sampleItem,
    id: '22222222-2222-4222-8222-222222222222',
    createdAt: '2026-12-26T13:30:00Z',
    updatedAt: '2026-12-26T13:30:00Z',
    description: 'Long feedback description\nSecond line of details',
    status: 'failed',
  };
  invokeMock.mockImplementation(async (channel: unknown) => {
    if (channel === 'chat:feedbackList') return [failedItem, sampleItem];
    if (channel === 'chat:feedbackRetry') return { ...failedItem, status: 'uploading' };
    if (channel === 'chat:feedbackDelete') return undefined;
    return undefined;
  });
  useFeedbackStore.setState({ items: [failedItem, sampleItem], loaded: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <FeedbackDialog
          open={true}
          onOpenChange={() => {}}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });

  const historyButton = Array.from(document.querySelectorAll('button')).find((btn) =>
    btn.textContent?.includes('我的反馈'),
  )!;
  await act(async () => {
    historyButton.click();
  });

  const card = document.querySelector('[data-slot="card"]');
  expect(card).not.toBeNull();
  const list = card?.querySelector('ul.divide-y');
  expect(list).not.toBeNull();

  const items = Array.from(list!.querySelectorAll('li'));
  expect(items).toHaveLength(2);

  const failedTime = items[0]!.querySelector('time');
  expect(failedTime?.getAttribute('dateTime')).toBe(failedItem.createdAt);
  const pendingTime = items[1]!.querySelector('time');
  expect(pendingTime?.getAttribute('dateTime')).toBe(sampleItem.createdAt);

  const failedStatus = Array.from(items[0]!.querySelectorAll('span')).find(
    (el) => el.textContent === '提交失败',
  );
  expect(failedStatus?.className).toContain('text-danger');
  const pendingStatus = Array.from(items[1]!.querySelectorAll('span')).find(
    (el) => el.textContent === '提交中',
  );
  expect(pendingStatus?.className).toContain('text-ink-2');

  const descButton = items[0]!.querySelector('button[aria-expanded]') as HTMLButtonElement;
  expect(descButton.getAttribute('aria-expanded')).toBe('false');
  expect(descButton.className).toContain('mask-r-from-80%');
  await act(async () => {
    descButton.click();
  });
  expect(descButton.getAttribute('aria-expanded')).toBe('true');
  expect(descButton.className).toContain('whitespace-pre-wrap');

  const retryButton = Array.from(items[0]!.querySelectorAll('button')).find((btn) =>
    btn.textContent?.includes('重试'),
  )!;
  await act(async () => {
    retryButton.click();
  });
  expect(invokeMock).toHaveBeenCalledWith('chat:feedbackRetry', failedItem.id);

  const deleteButton = items[1]!.querySelector('button[aria-label="删除"]') as HTMLButtonElement;
  await act(async () => {
    deleteButton.click();
  });
  expect(invokeMock).toHaveBeenCalledWith('chat:feedbackDelete', sampleItem.id);
});
