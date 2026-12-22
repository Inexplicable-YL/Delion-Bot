import { t as i18nT } from '../../../../core/protocol/i18n';
import { create } from 'zustand';
import { skipToken, useQuery } from '@tanstack/react-query';
import type {
  AgentToolOutput,
  ChatStreamEvent,
  ChatSessionSummary,
  WorkspaceChat,
} from '../../../../core/protocol/agent';
import { showToast } from '../../../../ui/Toast';
import { matchChatImageTokens } from '../../../../core/protocol/chat-input';
import { useChatDrafts } from '../composer/drafts';
import { forgetMessageQueue } from './message-queue';
import { releaseChatMedia } from '../reply/media';
import {
  agentClient,
  chatClient,
  onAgentEvent,
  onCompactionChanged,
  onCompactionStream,
  onPermissionRequestsChanged,
} from '../client';
import type { PermissionRequest } from '../../contract';

export function poolKey(projectId: string | null): string {
  return projectId ?? 'general';
}

interface SessionsState {
  lists: Record<string, ChatSessionSummary[]>;
  chats: Record<string, WorkspaceChat>;
  compacted: Record<string, { entryId: string; messages: ChatMessage[] }>;
  permissions: Partial<Record<string, PermissionRequest[]>>;
  refreshTimers: Record<string, ReturnType<typeof setTimeout>>;
  refresh: (projectId: string | null) => Promise<void>;
  putChat: (sessionId: string, chat: WorkspaceChat) => void;
  recoverStream: (sessionId: string) => Promise<void>;
  forgetSession: (sessionId: string) => void;
}

export function useSessionTitle(sessionId: string | null) {
  const listedTitle = useSessions((state) => {
    if (!sessionId) return undefined;
    for (const list of Object.values(state.lists)) {
      const session = list.find((item) => item.id === sessionId);
      if (session) return session.title;
    }
    return undefined;
  });
  const { data: storedTitle } = useQuery({
    queryKey: ['chat', 'sessionTitle', sessionId],
    queryFn:
      sessionId && listedTitle === undefined && window.nisyro
        ? () => chatClient.sessionTitle(sessionId)
        : skipToken,
  });
  return listedTitle ?? storedTitle;
}

const listRefreshDelayMs = 300;

export const useSessions = create<SessionsState>((set, get) => {
  const recovering = new Set<ChatMessage[]>();
  const scheduleListRefresh = (projectId: string | null) => {
    const key = poolKey(projectId);
    clearTimeout(get().refreshTimers[key]);
    const timer = setTimeout(() => {
      set((state) => ({
        refreshTimers: Object.fromEntries(
          Object.entries(state.refreshTimers).filter(([pool]) => pool !== key),
        ),
      }));
      void get()
        .refresh(projectId)
        .catch(() => {});
    }, listRefreshDelayMs);
    set((state) => ({ refreshTimers: { ...state.refreshTimers, [key]: timer } }));
  };

  return {
    lists: {},
    chats: {},
    compacted: {},
    permissions: {},
    refreshTimers: {},
    refresh: async (projectId) => {
      if (typeof window === 'undefined' || !window.nisyro) return;
      const sessions = await chatClient.listSessions({ projectId });
      set((state) => ({ lists: { ...state.lists, [poolKey(projectId)]: sessions } }));
    },
    putChat: (sessionId, chat) => {
      const previous = get().chats[sessionId];
      set((state) => ({ chats: { ...state.chats, [sessionId]: chat } }));
      if (previous?.messages.length === 0 && chat.messages[0]?.role === 'user')
        void get()
          .refresh(chat.projectId)
          .catch(() => {});
      else if ((previous?.messages.length ?? 0) !== chat.messages.length)
        scheduleListRefresh(chat.projectId);
    },
    recoverStream: async (sessionId) => {
      const previous = get().chats[sessionId];
      if (!previous?.running || recovering.has(previous.messages)) return;
      recovering.add(previous.messages);
      try {
        const fresh = await agentClient['open-session']({ sessionId });
        const current = get().chats[sessionId];
        if (
          !current?.running ||
          current.messages !== previous.messages ||
          current.revision !== previous.revision
        )
          return;
        get().putChat(sessionId, { ...fresh, queued: current.queued });
      } finally {
        recovering.delete(previous.messages);
      }
    },
    forgetSession: (sessionId) => {
      forgetMessageQueue(sessionId);
      const { attachments, drafts, clear, setAttachments } = useChatDrafts.getState();
      releaseChatMedia([
        ...(attachments[sessionId] ?? []).map((item) => item.id),
        ...matchChatImageTokens(drafts[sessionId]?.prompt ?? '').map((token) => token[2]!),
      ]);
      setAttachments(sessionId, []);
      clear(sessionId);
      set((state) => {
        const chats = { ...state.chats };
        delete chats[sessionId];
        const compacted = { ...state.compacted };
        delete compacted[sessionId];
        const permissions = { ...state.permissions };
        delete permissions[sessionId];
        const lists: Record<string, ChatSessionSummary[]> = {};
        for (const [key, list] of Object.entries(state.lists))
          lists[key] = list.filter((item) => item.id !== sessionId);
        return { chats, compacted, lists, permissions };
      });
    },
  };
});

export function querySessions(
  projectId: string | null,
  query: string,
): Promise<ChatSessionSummary[]> {
  return typeof window !== 'undefined' && window.nisyro
    ? chatClient.listSessions({ projectId, query })
    : Promise.resolve([]);
}

onAgentEvent('session-update', ({ sessionId, chat, base, from, messages }) => {
  const current = useSessions.getState().chats[sessionId];
  if (from === 0 || current?.revision === base)
    useSessions.getState().putChat(sessionId, {
      ...chat,
      messages: [...(current?.messages.slice(0, from) ?? []), ...messages],
    });
  else
    void agentClient['open-session']({ sessionId })
      .then((fresh) => useSessions.getState().putChat(sessionId, fresh))
      .catch(console.error);
});
onPermissionRequestsChanged(({ sessionId, requests }) => {
  useSessions.setState((state) => ({
    permissions: { ...state.permissions, [sessionId]: requests },
  }));
});
onCompactionChanged(({ sessionId, ...transcript }) => {
  useSessions.setState((state) => ({
    compacted: { ...state.compacted, [sessionId]: transcript },
  }));
});
onCompactionStream(({ sessionId, entryId, message }) => {
  useSessions.setState((state) => {
    const transcript = state.compacted[sessionId];
    if (transcript?.entryId !== entryId) return state;
    const messages = mergeStreamReply(transcript.messages, { sessionId, message });
    return { compacted: { ...state.compacted, [sessionId]: { entryId, messages } } };
  });
});
onAgentEvent('session-stream', (frame) => {
  const { sessionId, activeTool } = frame;
  const current = useSessions.getState().chats[sessionId];
  if (!current?.running) return;
  const messages = mergeStreamReply(current.messages, frame);
  if ('delta' in frame && messages === current.messages) {
    const last = messages.at(-1);
    const part = last?.parts?.at(-1);
    const { delta } = frame;
    if (
      !last ||
      last.role === 'user' ||
      (last.startedAt === delta.startedAt &&
        last.finishedAt === undefined &&
        part?.type === delta.type &&
        part.text.length < delta.offset)
    )
      void useSessions.getState().recoverStream(sessionId).catch(console.error);
    return;
  }
  useSessions.getState().putChat(sessionId, {
    ...current,
    messages,
    activeTool,
    ...(frame.contextUsage !== undefined && { contextUsage: frame.contextUsage }),
  });
  if ('delta' in frame)
    useSessions.setState((state) => {
      const transcript = state.compacted[sessionId];
      if (!transcript) return state;
      const messages = mergeStreamReply(transcript.messages, frame);
      return {
        ...state,
        compacted: { ...state.compacted, [sessionId]: { ...transcript, messages } },
      };
    });
});
onAgentEvent('queue', ({ sessionId, queued }) => {
  const current = useSessions.getState().chats[sessionId];
  if (current) useSessions.getState().putChat(sessionId, { ...current, queued });
});

type ChatMessage = WorkspaceChat['messages'][number];
type ToolStep = NonNullable<ChatMessage['toolResults']>[number];

export function mergeStreamReply(messages: ChatMessage[], frame: ChatStreamEvent): ChatMessage[] {
  const last = messages.at(-1);
  if ('delta' in frame) {
    const { delta } = frame;
    const part = last?.parts?.at(-1);
    if (
      last?.role !== 'assistant' ||
      last.finishedAt !== undefined ||
      last.startedAt !== delta.startedAt ||
      part?.type !== delta.type ||
      part.text.length !== delta.offset
    )
      return messages;
    const parts = [...last.parts!.slice(0, -1), { ...part, text: part.text + delta.text }];
    return [
      ...messages.slice(0, -1),
      { ...last, parts, content: delta.type === 'text' ? last.content + delta.text : last.content },
    ];
  }
  const { message } = frame;
  return last?.role === 'assistant' &&
    last.startedAt === message.startedAt &&
    last.finishedAt === undefined
    ? [...messages.slice(0, -1), keepToolImages(last, message)]
    : [...messages, message];
}

function keepToolImages(previous: ChatMessage | undefined, next: ChatMessage): ChatMessage {
  const images = new Map<string, NonNullable<AgentToolOutput['image']>>();
  for (const step of previous?.toolResults ?? [])
    if (step.output?.image) images.set(step.id, step.output.image);
  if (!images.size) return next;
  const fill = (step: ToolStep): ToolStep => {
    const image = images.get(step.id);
    return image && step.output && !step.output.image
      ? { ...step, output: { ...step.output, image } }
      : step;
  };
  return {
    ...next,
    ...(next.toolResults && { toolResults: next.toolResults.map(fill) }),
    ...(next.parts && {
      parts: next.parts.map((part) =>
        part.type === 'tools' ? { ...part, results: part.results.map(fill) } : part,
      ),
    }),
  };
}

export async function updateSession(
  sessionId: string,
  patch: { archived?: boolean; pinned?: boolean },
): Promise<void> {
  if (!window.nisyro) throw new Error(i18nT('chat.chat_management_is_only'));
  await chatClient.update({ id: sessionId, patch });
  await refreshSessionLists();
}

export async function moveSession(sessionId: string, projectId: string | null): Promise<void> {
  if (!window.nisyro) throw new Error(i18nT('chat.chat_management_is_only'));
  await chatClient.move({ id: sessionId, projectId });
  await refreshSessionLists();
}

export async function exportSessionArchive(sessionId: string): Promise<void> {
  const { saved, missing } = await chatClient.export(sessionId);
  if (saved)
    showToast({
      variant: missing.length ? 'neutral' : 'success',
      title: missing.length
        ? i18nT('chat.the_session_was_exported')
        : i18nT('chat.session_exported'),
      description: missing.length ? missing.join('、') : undefined,
    });
}

export async function renameSession(sessionId: string, title: string): Promise<void> {
  await agentClient['run-command']({ sessionId, name: 'name', args: title });
  await refreshSessionLists();
}

export async function refreshSessionLists(): Promise<void> {
  await Promise.all(
    Object.keys(useSessions.getState().lists).map((key) =>
      useSessions.getState().refresh(key === 'general' ? null : key),
    ),
  );
}
