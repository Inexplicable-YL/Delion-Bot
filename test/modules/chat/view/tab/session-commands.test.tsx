// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';

const invoke = vi.hoisted(() => {
  const invoke = vi.fn();
  window.delionBot = { bridge: { invoke, subscribe: () => () => {} } } as unknown as NonNullable<
    typeof window.delionBot
  >;
  return invoke;
});

import { ChatTabSourceProvider } from '../../../../../src/modules/chat/view/ChatSource';
import { useChatDrafts } from '../../../../../src/modules/chat/view/composer/drafts';
import { useSessions } from '../../../../../src/modules/chat/view/session/sessions';
import { useChat } from '../../../../../src/modules/chat/view/tab/use-chat';

it('opens the connector page, creates a session in the current project, and forks the latest reply', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const sessionId = '00000000-0000-4000-8000-000000000001';
  const projectId = '00000000-0000-4000-8000-000000000002';
  const forkedId = '00000000-0000-4000-8000-000000000003';
  const chat: WorkspaceChat = {
    sessionId,
    projectId,
    cwd: null,
    configured: false,
    providerId: null,
    providerName: null,
    model: '',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: [
      { role: 'assistant', entryId: 'earlier', content: 'Earlier reply' },
      { role: 'assistant', entryId: 'latest', content: 'Latest reply' },
      { role: 'user', content: 'Draft question' },
    ],
  };
  useSessions.setState({ chats: { [sessionId]: chat } });
  invoke.mockImplementation(async (channel) =>
    channel === 'agent:fork' ? { ...chat, sessionId: forkedId } : undefined,
  );
  const navigate = vi.fn(() => true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement('div');
  const root = createRoot(host);
  function Composer() {
    const [, state] = useChat(sessionId);
    return <button onClick={() => void state.send([])}>发送</button>;
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ChatTabSourceProvider
            source={{
              navigate,
              opensLink: () => false,
              workbench: { open() {}, openDocument() {}, close() {} },
            }}
          >
            <Composer />
          </ChatTabSourceProvider>
        </QueryClientProvider>,
      ),
    );
    for (const [prompt, target] of [
      ['/连接器管理', { page: 'connectors' }],
      ['/new', { page: 'chat', projectId }],
      ['/创建对话分支', { page: 'chat', projectId, sessionId: forkedId }],
    ] as const) {
      await act(async () => {
        useChatDrafts.getState().update(sessionId, { prompt });
        host.querySelector('button')!.click();
      });
      expect(navigate).toHaveBeenLastCalledWith(target);
    }
    expect(invoke).toHaveBeenCalledWith('agent:fork', { sessionId, entryId: 'latest' });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    useChatDrafts.setState({ drafts: {} });
    vi.unstubAllGlobals();
  }
});
