// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatSessionMenu } from '../../../../../src/modules/chat/view/tab/ChatSessionMenu';
import type { WorkspaceEntry } from '../../../../../src/modules/workspace/contract';

vi.mock('../../../../../src/modules/chat/view/feedback/FeedbackDialog', () => ({
  FeedbackDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="feedback-dialog" /> : null,
}));

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'nisyro', {
    configurable: true,
    value: {
      platform: 'win32',
      bridge: { invoke: vi.fn().mockResolvedValue([]), subscribe: () => () => {} },
    },
  });
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

async function openMenu({
  project,
  messages = [],
  canFeedback,
}: {
  project?: WorkspaceEntry;
  messages?: readonly { role: 'user' | 'assistant'; content: string }[];
  canFeedback?: boolean;
} = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const queryClient = new QueryClient();
  await act(async () => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <ChatSessionMenu
          canDownload={false}
          canFeedback={canFeedback}
          messages={messages}
          project={project}
          sessionId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  });
  const trigger = host.querySelector('button')!;
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  return document.querySelector('[role="menu"]')!;
}

const sampleMessages = [{ role: 'user' as const, content: 'Hello' }];

it('shows Feedback in an independent second section for normal sessions', async () => {
  const menu = await openMenu({ messages: sampleMessages, canFeedback: true });
  const children = Array.from(menu.children);
  const sepIndex = children.findIndex((node) => node.getAttribute('role') === 'separator');
  expect(sepIndex).toBeGreaterThan(0);
  const afterSep = children.slice(sepIndex + 1);
  expect(afterSep).toHaveLength(1);
  expect(afterSep[0]?.textContent).toContain('反馈');

  await act(async () => {
    (afterSep[0] as HTMLElement).click();
  });
  expect(document.querySelector('[data-testid="feedback-dialog"]')).not.toBeNull();
});

it('shows Feedback together with Open in the second section for project sessions', async () => {
  const project = {
    id: 'p1',
    kind: 'project',
    name: 'Demo',
    path: 'D:/demo',
  } as WorkspaceEntry;
  const menu = await openMenu({ project, messages: sampleMessages, canFeedback: true });
  const children = Array.from(menu.children);
  const sepIndex = children.findIndex((node) => node.getAttribute('role') === 'separator');
  expect(sepIndex).toBeGreaterThan(0);
  const afterSep = children.slice(sepIndex + 1);
  expect(afterSep).toHaveLength(2);
  expect(afterSep[0]?.textContent).toContain('打开');
  expect(afterSep[1]?.textContent).toContain('反馈');
});

it('hides Feedback and separator for new empty normal sessions', async () => {
  const menu = await openMenu({ messages: [], canFeedback: false });
  const children = Array.from(menu.children);
  expect(children.some((node) => node.getAttribute('role') === 'separator')).toBe(false);
  expect(menu.textContent).not.toContain('反馈');
});

it('hides Feedback for new empty project sessions while keeping Open', async () => {
  const project = {
    id: 'p1',
    kind: 'project',
    name: 'Demo',
    path: 'D:/demo',
  } as WorkspaceEntry;
  const menu = await openMenu({ project, messages: [], canFeedback: false });
  const children = Array.from(menu.children);
  const sepIndex = children.findIndex((node) => node.getAttribute('role') === 'separator');
  expect(sepIndex).toBeGreaterThan(0);
  const afterSep = children.slice(sepIndex + 1);
  expect(afterSep).toHaveLength(1);
  expect(afterSep[0]?.textContent).toContain('打开');
  expect(menu.textContent).not.toContain('反馈');
});
