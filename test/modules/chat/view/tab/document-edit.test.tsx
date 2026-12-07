// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceChat } from '../../../../../src/core/protocol/agent';

const bridge = vi.hoisted(() => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  window.delionBot = { bridge: { invoke, subscribe: () => () => {} } } as unknown as NonNullable<
    typeof window.delionBot
  >;
  return { invoke };
});

import { ChatTabSourceProvider } from '../../../../../src/modules/chat/view/ChatSource';
import { useChat } from '../../../../../src/modules/chat/view/tab/use-chat';
import { useChatDrafts } from '../../../../../src/modules/chat/view/composer/drafts';
import { useSessions } from '../../../../../src/modules/chat/view/session/sessions';
import { CHAT_TOKEN_CHARACTER } from '../../../../../src/core/protocol/chat-input';

afterEach(() => {
  useChatDrafts.setState({ drafts: {} });
  vi.unstubAllGlobals();
});

it('sends the current file with the visible skill token exactly once', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const sessionId = '00000000-0000-4000-8000-000000000001';
  const path = '/storage/chat-share/session/report.docx';
  useSessions.setState({
    chats: {
      [sessionId]: {
        sessionId,
        projectId: null,
        messages: [],
        configured: true,
      } as unknown as WorkspaceChat,
    },
  });
  const prompt = `${CHAT_TOKEN_CHARACTER} Add a heading`;
  const tokens = [
    { at: 0, token: { kind: 'skill' as const, name: 'docx', origin: 'builtin' as const } },
  ];
  useChatDrafts.getState().update(sessionId, { prompt, tokens });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Composer() {
    const [, chat] = useChat(sessionId);
    return (
      <button onClick={() => void chat.send([{ key: path, title: 'report.docx' }])}>Send</button>
    );
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ChatTabSourceProvider
            source={{
              document: { key: path, title: 'report.docx', sessionId },
              navigate: () => false,
              workbench: { open() {}, openDocument() {}, close() {} },
              opensLink: () => false,
            }}
          >
            <Composer />
          </ChatTabSourceProvider>
        </QueryClientProvider>,
      ),
    );
    bridge.invoke.mockClear();
    await act(async () => host.querySelector('button')!.click());
    const request = bridge.invoke.mock.calls.find(([channel]) => channel === 'agent:ask')?.[1];
    expect(request).toMatchObject({
      sessionId,
      context: [path],
      text: prompt,
      tokens,
    });
    expect(request.text).toContain('Add a heading');
    expect(useChatDrafts.getState().drafts[sessionId]?.prompt ?? '').toBe('');
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
