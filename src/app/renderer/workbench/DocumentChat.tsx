import { useState, type ReactNode } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChatBubbleLeftIcon } from '@heroicons/react/24/outline';
import type { ChatComment } from '../../../core/protocol/agent';
import { errorMessage } from '../../../core/protocol/contract';
import { appendChatComment, ChatTab } from '../../../modules/chat/view';
import { chatStorageSessionId, useWorkspaceStore } from '../../../modules/workspace/view';
import { Button } from '../../../ui/Button';
import { showToast } from '../../../ui/Toast';
import { createSession } from '../navigation/view';
import { ErrorBoundary } from '../shell/ErrorBoundary';
import { useWorkbenchLayout } from './layout-store';

export function DocumentChat({
  entryId,
  groupId,
  children,
}: {
  entryId: string;
  groupId: string;
  children: (onQuote: (comment: ChatComment) => void) => ReactNode;
}) {
  const owner = useWorkbenchLayout((state) => state.owner);
  const linkedSession = useWorkspaceStore(({ workspace: { directory, entries } }) =>
    directory
      ? chatStorageSessionId(
          directory,
          entries.find((entry) => entry.id === entryId)?.path ?? entryId,
        )
      : null,
  );
  const projectId = owner?.kind === 'project' ? owner.id : null;
  const options = queryOptions({
    queryKey: ['document-chat', projectId],
    queryFn: () => createSession(projectId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  const client = useQueryClient();
  const { data: projectSession, isFetching } = useQuery({ ...options, enabled: false });
  const sessionId = linkedSession ?? (owner?.kind === 'session' ? owner.id : projectSession);
  const [reveal, setReveal] = useState<ChatComment>();

  const open = async (comment?: ChatComment) => {
    try {
      const id = sessionId ?? (await client.fetchQuery(options));
      if (comment) {
        appendChatComment(id, comment);
        setReveal(comment);
      }
    } catch (cause) {
      showToast({ variant: 'error', title: '打开对话失败', description: errorMessage(cause) });
    }
  };

  return (
    <>
      {children((comment) => void open(comment))}
      {sessionId ? (
        <ErrorBoundary key={sessionId} title="悬浮对话遇到错误">
          <ChatTab tabId={`chat:${sessionId}`} groupId={groupId} floating reveal={reveal} />
        </ErrorBoundary>
      ) : (
        <Button
          className="absolute inset-x-app-inset bottom-app-inset z-drawer mx-auto min-h-floating-chat-row max-w-floating-chat rounded-window bg-surface shadow-raised"
          variant="secondary"
          size="sm"
          disabled={isFetching}
          onClick={() => void open()}
        >
          <ChatBubbleLeftIcon />
          {isFetching ? '正在打开对话…' : '打开对话'}
        </Button>
      )}
    </>
  );
}
