import { useState, type ReactNode } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatComment, ChatMediaView } from '../../../core/protocol/agent';
import { errorMessage } from '../../../core/protocol/contract';
import {
  appendChatComment,
  appendChatImage,
  chatClient,
  ChatTab,
  useChatTabSource,
} from '../../../modules/chat/view';
import { chatStorageSessionId, useWorkspaceStore } from '../../../modules/workspace/view';
import { Spinner } from '../../../ui/Spinner';
import { showToast } from '../../../ui/Toast';
import { ErrorBoundary } from '../shell/ErrorBoundary';
import { walkGroups } from './layout-schema';
import { useWorkbenchLayout } from './layout-store';
import { t } from '../../../core/protocol/i18n';

export function DocumentChat({
  entryId,
  groupId,
  children,
}: {
  entryId: string;
  groupId: string;
  children: (
    onQuote: (comment: ChatComment, image?: ChatMediaView) => void,
    bottomInset: number,
  ) => ReactNode;
}) {
  const owner = useWorkbenchLayout((state) => state.owner);
  const { document } = useChatTabSource();
  const root = useWorkbenchLayout((state) => state.root);
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const path = useWorkspaceStore(
    (state) => state.workspace.entries.find((entry) => entry.id === entryId)?.path ?? entryId,
  );
  const linkedSession =
    document?.sessionId ?? (directory ? chatStorageSessionId(directory, path) : null);
  const projectId = !linkedSession && owner?.kind === 'project' ? owner.id : null;
  const opened = projectId
    ? walkGroups(root).flatMap((group) =>
        group.tabs.filter((tab) => tab.startsWith('chat:')).map((tab) => tab.slice(5)),
      )
    : [];
  const key = JSON.stringify([projectId, path]);
  const selected = useWorkbenchLayout((state) => state.documentChatSessions[key]);
  const queryKey = ['chat', 'projectFileSessions', projectId, path, opened] as const;
  const options = queryOptions({
    queryKey: [...queryKey, selected],
    queryFn: () =>
      chatClient.projectFileSessions({ projectId: projectId!, path, opened, selected }),
    networkMode: 'always',
    gcTime: 0,
    retry: false,
  });
  const client = useQueryClient();
  const inference = useQuery({ ...options, enabled: projectId !== null });
  const [expandedOnSwitch, setExpandedOnSwitch] = useState(false);
  const select = (id: string, expanded: boolean) => {
    setExpandedOnSwitch(expanded);
    if (inference.data)
      client.setQueryData([...queryKey, id], { ...inference.data, sessionId: id });
    useWorkbenchLayout.setState((state) => ({
      documentChatSessions: { ...state.documentChatSessions, [key]: id },
    }));
  };
  const draftOptions = queryOptions({
    queryKey: ['chat', 'project-file-draft', projectId, path],
    queryFn: () => chatClient.createProjectFileSession(projectId!),
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  const needsDraft =
    projectId !== null && ((!opened.length && !selected) || inference.data?.sessionId === null);
  const draft = useQuery({ ...draftOptions, enabled: needsDraft });
  const sessionId =
    linkedSession ??
    (owner?.kind === 'session'
      ? owner.id
      : (inference.data?.sessionId ?? (needsDraft ? draft.data : undefined)));
  const [reveal, setReveal] = useState<ChatComment>();
  const [bottomInset, setBottomInset] = useState(0);
  const groups = walkGroups(root);
  const docked =
    sessionId &&
    groups.some((group) => group.id === groupId) &&
    groups.some((group) => group.id !== groupId && group.active === `chat:${sessionId}`);

  const quote = async (comment: ChatComment, image?: ChatMediaView) => {
    try {
      const id =
        sessionId ??
        (projectId
          ? ((await client.fetchQuery(options)).sessionId ??
            (await client.fetchQuery(draftOptions)))
          : null);
      if (id) {
        if (image) appendChatImage(id, image);
        appendChatComment(
          id,
          image ? { ...comment, image: { id: image.id, name: image.name } } : comment,
        );
        setReveal(comment);
      }
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('shell.couldn_t_open_chat_2'),
        description: errorMessage(cause),
      });
    }
  };

  if (docked) return children((comment, image) => void quote(comment, image), 0);

  return (
    <>
      {children((comment, image) => void quote(comment, image), bottomInset)}
      {sessionId ? (
        <ErrorBoundary key={sessionId} title={t('shell.floating_chat_error')}>
          <ChatTab
            tabId={`chat:${sessionId}`}
            groupId={groupId}
            floating
            initiallyExpanded={expandedOnSwitch}
            onCompactInset={setBottomInset}
            reveal={reveal}
            sessionPicker={
              projectId && inference.data?.sessions.length
                ? { sessions: inference.data.sessions, onSelect: select }
                : undefined
            }
          />
        </ErrorBoundary>
      ) : (
        <div
          className="absolute inset-x-app-inset bottom-app-inset z-drawer mx-auto flex min-h-floating-chat-row max-w-floating-chat items-center gap-2 rounded-floating-chat bg-surface p-floating-chat-inset text-ui-body text-ink-2 shadow-raised touch:rounded-floating-chat-touch touch:p-floating-chat-inset-touch in-data-wallpaper:glass-thick"
          role="status"
        >
          {inference.isError || draft.isError ? (
            t('shell.couldn_t_open_chat_2')
          ) : (
            <>
              <Spinner /> {t('shell.opening_chat')}
            </>
          )}
        </div>
      )}
    </>
  );
}
