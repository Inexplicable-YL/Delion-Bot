import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChatAskInput,
  ChatComment,
  ChatMediaView,
  ChatQueuedDraft,
  PermissionMode,
  SessionCommandName,
  WorkspaceChat,
} from '../../../../core/protocol/agent';
import type { LlmProviderView } from '../../../../core/protocol/llm';
import { llmModelSettings } from '../../../../core/protocol/llm-models';
import { parseSessionCommand } from '../../../../core/protocol/agent';
import {
  CHAT_TOKEN_CHARACTER,
  chatInputText,
  joinChatInputs,
  type ChatTokenPosition,
  hasChatImages,
  parseChatBlocks,
  stripChatImageTokens,
} from '../../../../core/protocol/chat-input';
import { agentClient, chatClient, commandRepliesKey } from '../client';
import { showToast } from '../../../../ui/Toast';
import { useChatTabSource } from '../ChatSource';
import { useSessions } from '../session/sessions';
import { enqueueMessage } from '../session/message-queue';
import type { SendMode } from '../composer/send-shortcuts';
import { isSessionViewed, useRuns } from '../session/runs';
import {
  addChatAttachment,
  emptyAttachments,
  emptyDraft,
  useChatDrafts,
  type ChatReference,
} from '../composer/drafts';
import type { ReferenceSource } from '../ChatSource';
import { referenceContext, sourceReferences } from '../composer/reference-tokens';
import { releaseChatMedia } from '../reply/media';
import { openSidechat } from '../session/sidechat-store';
import { errorMessage } from '../../../../core/protocol/contract';

export type { ChatReference };

export const goalStatus = {
  active: 'chat.in_progress',
  paused: 'chat.suspended',
  blocked: 'chat.blocked',
  complete: 'chat.completed',
};

export function canSendInput(
  text: string,
  direct: boolean,
  attachmentCount = 0,
  commentCount = 0,
): boolean {
  return direct
    ? text.trim().length > 0
    : Boolean(text.trim() || hasChatImages(text) || attachmentCount || commentCount);
}

export function shouldRestoreDraft(
  fresh: WorkspaceChat | null,
  sentText: string,
  tokens?: ChatTokenPosition[],
): boolean {
  if (!fresh) return true;
  const stripped = tokens?.length ? chatInputText(sentText) : stripChatImageTokens(sentText);
  return !fresh.messages.some((message) => message.role === 'user' && message.content === stripped);
}

type ChatMessage = WorkspaceChat['messages'][number];

export type SentTurn = { message: ChatMessage; keptMessages?: number };

export function showSentMessage(
  chat: WorkspaceChat | null,
  sent: SentTurn | null,
): WorkspaceChat | null {
  if (!chat || !sent) return chat;
  const arrived = chat.messages.some(
    (message) =>
      message.role === 'user' && (message.startedAt ?? 0) >= (sent.message.startedAt ?? 0),
  );
  return arrived
    ? chat
    : {
        ...chat,
        running: true,
        messages: [...chat.messages.slice(0, sent.keptMessages), sent.message],
      };
}

function sentMessage(text: string, extras: Partial<ChatMessage>): ChatMessage {
  const images = parseChatBlocks(text).flatMap((block) =>
    block.type === 'image' ? [{ id: block.id, name: block.name }] : [],
  );
  return {
    role: 'user',
    content: extras.tokens?.length ? chatInputText(text) : stripChatImageTokens(text),
    startedAt: Date.now(),
    ...(images.length ? { images } : {}),
    ...extras,
  };
}

export function useChatDraft(sessionId: string) {
  return useChatDrafts((state) => state.drafts[sessionId] ?? emptyDraft);
}

export function useChat(sessionId: string, referenceSource?: ReferenceSource) {
  const queryClient = useQueryClient();
  const { navigate, document } = useChatTabSource();
  const storedChat = useSessions((state) => state.chats[sessionId] ?? null);
  const [sent, setSent] = useState<SentTurn | null>(null);
  const chat = showSentMessage(storedChat, sent);
  const attachments = useChatDrafts((state) => state.attachments[sessionId] ?? emptyAttachments);
  const setAttachments = (items: ChatMediaView[]) =>
    useChatDrafts.getState().setAttachments(sessionId, items);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const updateDraft = useChatDrafts((state) => state.update);
  const clearDraft = useChatDrafts((state) => state.clear);
  const flushReference = referenceSource?.flushReference;

  const [attachSession] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    useRuns.getState().startViewing(sessionId);
    return () => useRuns.getState().stopViewing(sessionId);
  });

  useQuery({
    queryKey: ['chat-session-seed', sessionId],
    enabled: !chat && Boolean(window.nisyro),
    queryFn: async () => {
      try {
        useSessions.getState().putChat(sessionId, await agentClient['open-session']({ sessionId }));
        const restored = await agentClient['take-restored-input']({ sessionId });
        if (restored) {
          restoreQueued(sessionId, restored);
          showToast({
            variant: 'neutral',
            title: i18nT('chat.the_last_undelivered_message'),
          });
        }
      } catch (e) {
        setError(errorMessage(e));
      }
      return null;
    },
  });

  const busy = pending > 0 || Boolean(chat?.running);
  const setPrompt = (update: (current: string) => string, tokens?: ChatTokenPosition[]) => {
    const draft = useChatDrafts.getState().drafts[sessionId] ?? emptyDraft;
    const prompt = update(draft.prompt);
    updateDraft(sessionId, {
      prompt,
      tokens:
        tokens ??
        (draft.tokens ?? []).filter(({ at }) => chatInputText(prompt)[at] === CHAT_TOKEN_CHARACTER),
    });
  };
  const setComments = (comments: ChatComment[]) => updateDraft(sessionId, { comments });

  const removeAttachment = (id: string) => {
    const current = useChatDrafts.getState().attachments[sessionId] ?? emptyAttachments;
    setAttachments(current.filter((item) => item.id !== id));
    releaseChatMedia([id]);
  };

  const send = async (
    references: ChatReference[],
    onSending?: () => void,
    mode: SendMode = 'insert',
  ) => {
    const draft = useChatDrafts.getState().drafts[sessionId] ?? emptyDraft;
    const text = draft.prompt;
    const tokens = draft.tokens;
    const comments = draft.comments ?? [];
    if (!window.nisyro || !canSendInput(text, false, attachments.length, comments.length)) return;
    const requested = sessionId;
    const hasImages = hasChatImages(text);
    const command = parseSessionCommand(hasImages ? stripChatImageTokens(text) : text);
    if (command) {
      if (busy && command.name !== 'goal') setError(i18nT('chat.the_command_cannot_be_2'));
      else if (command.name === 'goal' && tokens?.length)
        setError(i18nT('chat.please_use_plain_text'));
      else if (hasImages) setError(i18nT('chat.the_command_cannot_be'));
      else if (comments.length) setError(i18nT('chat.commands_cannot_be_accompanied'));
      else await runCommand(command.name, command.args, draft, references);
      return;
    }
    const sentReferences = references.filter((ref) => !ref.session);
    if (document && !sentReferences.some((ref) => ref.key === document.key))
      sentReferences.push({ key: document.key, title: document.title });
    const sentSessions = references.flatMap((ref) =>
      ref.session ? [{ id: ref.key, title: ref.title }] : [],
    );
    const sentAttachments = attachments;
    const input: ChatAskInput = {
      text,
      tokens,
      attachments: sentAttachments.map((item) => item.id),
      context: sentReferences.map((ref) => ref.key),
      ...(sentSessions.length ? { sessions: sentSessions } : {}),
      comments,
    };
    const flush = async () => {
      if (!flushReference) return;
      for (const ref of sentReferences) {
        if (!ref.key.startsWith('source:') && !ref.key.endsWith('/')) await flushReference(ref.key);
      }
    };
    const submit = async (message: ChatAskInput) => {
      const result = await agentClient.ask({ sessionId: requested, ...message });
      if (result.sessionId) useSessions.getState().putChat(result.sessionId, result);
    };
    onSending?.();
    setError(null);
    if (busy && draft.referenceFolders?.length)
      updateDraft(requested, { prompt: '', tokens: [], comments: [] });
    else clearDraft(requested);
    setAttachments([]);
    if (busy && mode === 'queue') {
      enqueueMessage(requested, input, async (message) => {
        await flush();
        await submit(message);
      });
      return;
    }
    setPending((count) => count + 1);
    if (!busy)
      setSent({
        message: sentMessage(text, {
          ...(tokens?.length ? { tokens } : {}),
          ...(sentReferences.length
            ? { sources: sentReferences.map((ref) => ({ key: ref.key, title: ref.key })) }
            : {}),
          ...(sentSessions.length ? { sessions: sentSessions } : {}),
          ...(sentAttachments.length
            ? { attachments: sentAttachments.map(({ name }) => ({ name })) }
            : {}),
          ...(comments.length ? { comments } : {}),
        }),
      });
    try {
      await flush();
    } catch (e) {
      showToast({
        variant: 'error',
        title: i18nT('chat.sending_failed'),
        description: errorMessage(e),
      });
      setSent(null);
      setPending((count) => Math.max(0, count - 1));
      updateDraft(requested, draft);
      setAttachments(sentAttachments);
      return;
    }
    try {
      await submit(input);
    } catch (e) {
      setError(errorMessage(e));
      if (isSessionViewed(requested)) {
        const fresh = await agentClient['open-session']({ sessionId: requested }).catch(() => null);
        if (fresh) useSessions.getState().putChat(requested, fresh);
        if (isSessionViewed(requested) && shouldRestoreDraft(fresh, text, tokens)) {
          updateDraft(requested, draft);
          setAttachments(sentAttachments);
        }
      }
    } finally {
      setSent(null);
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const runGoal = async (args: string, draft?: typeof emptyDraft) => {
    setError(null);
    if (draft) clearDraft(sessionId);
    try {
      if (
        (args === 'pause' || args === 'clear') &&
        storedChat?.goal?.status === 'active' &&
        storedChat.queued?.length
      )
        restoreQueued(sessionId, await agentClient['withdraw-queued']({ sessionId }));
      const result = await agentClient['run-command']({ sessionId, name: 'goal', args });
      useSessions.getState().putChat(sessionId, result);
      if (!args && isSessionViewed(sessionId)) {
        const goal = result.goal;
        showToast(
          goal
            ? {
                variant: 'neutral',
                title: i18nT('chat.target_2', { value0: i18nT(goalStatus[goal.status]) }),
                description: goal.objective,
              }
            : {
                variant: 'neutral',
                title: i18nT('chat.there_are_no_goals'),
                description: i18nT('chat.enter_goal_and_the'),
              },
        );
      }
    } catch (cause) {
      setError(errorMessage(cause));
      if (draft && !useChatDrafts.getState().drafts[sessionId]?.prompt)
        updateDraft(sessionId, draft);
    }
  };

  const runCommand = async (
    name: SessionCommandName,
    args: string,
    draft: typeof emptyDraft,
    references: ChatReference[],
  ) => {
    if (!window.nisyro) return;
    const requested = sessionId;
    const text = draft.prompt;
    if (attachments.length) {
      setError(i18nT('chat.the_command_cannot_attach'));
      return;
    }
    if (name === 'goal') return runGoal(args, draft);
    setError(null);
    if (name === 'new' || name === 'connector' || name === 'fork') {
      if (args) {
        setError(i18nT('chat.this_command_requires_no'));
        return;
      }
      if (name !== 'fork') {
        const opened =
          name === 'new'
            ? navigate({ page: 'chat', projectId: storedChat?.projectId ?? null })
            : navigate({ page: 'connectors' });
        if (opened) clearDraft(requested);
        return;
      }
      const entryId = storedChat?.messages.findLast(
        (message) => message.role === 'assistant' && message.content && message.entryId,
      )?.entryId;
      if (!entryId) {
        setError(i18nT('chat.the_conversation_has_no'));
        return;
      }
      setPending((count) => count + 1);
      try {
        await fork(entryId);
        if (useChatDrafts.getState().drafts[requested]?.prompt === text) clearDraft(requested);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setPending((count) => Math.max(0, count - 1));
      }
      return;
    }
    clearDraft(requested);
    if (name === 'btw') {
      if (!args) {
        void openSidechat(requested);
        return;
      }
      try {
        const files = references.filter((ref) => !ref.session);
        for (const ref of files) {
          if (!ref.key.startsWith('source:') && !ref.key.endsWith('/'))
            await flushReference?.(ref.key);
        }
        await openSidechat(requested, {
          question: {
            text: args,
            attachments: [],
            context: files.map((ref) => ref.key),
            sessions: references
              .filter((ref) => ref.session)
              .map((ref) => ({ id: ref.key, title: ref.title })),
            comments: [],
          },
        });
      } catch (error) {
        setError(errorMessage(error));
        if (isSessionViewed(requested) && !useChatDrafts.getState().drafts[requested]?.prompt)
          updateDraft(requested, draft);
      }
      return;
    }
    setPending((count) => count + 1);
    try {
      const replies = await chatClient.runLocalCommand({ sessionId: requested, name, args });
      await queryClient.cancelQueries({ queryKey: commandRepliesKey(requested) });
      queryClient.setQueryData(commandRepliesKey(requested), replies);
      const sessions = useSessions.getState();
      void sessions.refresh(sessions.chats[requested]?.projectId ?? null).catch(() => {});
    } catch (e) {
      setError(errorMessage(e));
      if (isSessionViewed(requested)) updateDraft(requested, { prompt: text });
    } finally {
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const restoreQueued = (requested: string, queued: ChatQueuedDraft | null) => {
    if (!queued) return;
    const current = useChatDrafts.getState().drafts[requested] ?? emptyDraft;
    const restored = joinChatInputs([queued, { text: current.prompt, tokens: current.tokens }]);
    updateDraft(requested, {
      prompt: restored.text,
      tokens: restored.tokens,
      comments: [...queued.comments, ...(current.comments ?? [])],
    });
    if (isSessionViewed(requested)) {
      const list = useChatDrafts.getState().attachments[requested] ?? emptyAttachments;
      setAttachments([...queued.attachments, ...list]);
    } else releaseChatMedia(queued.attachments.map(({ id }) => id));
  };

  const stop = () => {
    const requested = sessionId;
    void agentClient['cancel-run']({ sessionId: requested })
      .then((queued) => restoreQueued(requested, queued))
      .catch(() => {});
  };

  const resume = async () => {
    if (busy || !window.nisyro || !chat?.resumeId) return;
    setError(null);
    setPending((count) => count + 1);
    try {
      const result = await agentClient['resume-run']({ sessionId, resumeId: chat.resumeId });
      useSessions.getState().putChat(sessionId, result);
    } catch (cause) {
      setError(errorMessage(cause));
      refresh();
    } finally {
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const stopTask = (taskId: string) => {
    void agentClient['stop-task']({ sessionId, taskId }).catch((e: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.stop_failed'),
        description: errorMessage(e),
      }),
    );
  };

  const editLast = async (
    text: string,
    comments: ChatComment[] = [],
    tokens?: ChatTokenPosition[],
  ) => {
    if (!window.nisyro || busy) return;
    const requested = sessionId;
    const last = storedChat?.messages.findLast((message) => message.role === 'user');
    const references = referenceContext(
      text,
      sourceReferences(last?.sources ?? [], last?.sessions),
    );
    const files = references.filter((ref) => !ref.session);
    const sessions = references.flatMap((ref) =>
      ref.session ? [{ id: ref.key, title: ref.title }] : [],
    );
    setPending((count) => count + 1);
    setError(null);
    if (storedChat)
      setSent({
        message: sentMessage(text, {
          ...(comments.length ? { comments } : {}),
          ...(tokens?.length ? { tokens } : {}),
          ...(files.length ? { sources: files.map(({ key }) => ({ key, title: key })) } : {}),
          ...(sessions.length ? { sessions } : {}),
        }),
        keptMessages: storedChat.messages.findLastIndex((message) => message.role === 'user'),
      });
    try {
      const result = await agentClient.ask({
        sessionId: requested,
        text,
        attachments: [],
        context: files.map(({ key }) => key),
        ...(sessions.length ? { sessions } : {}),
        comments,
        replaceLastUser: true,
        tokens,
      });
      if (result.sessionId) useSessions.getState().putChat(result.sessionId, result);
    } catch (e) {
      if (isSessionViewed(requested))
        showToast({
          variant: 'error',
          title: i18nT('chat.regeneration_failed'),
          description: errorMessage(e),
        });
    } finally {
      setSent(null);
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const askAbout = async (text: string, context: string[]) => {
    if (!window.nisyro) return;
    const requested = sessionId;
    setPending((count) => count + 1);
    setError(null);
    if (!busy)
      setSent({
        message: sentMessage(
          text,
          context.length ? { sources: context.map((key) => ({ key, title: key })) } : {},
        ),
      });
    try {
      const result = await agentClient.ask({
        sessionId: requested,
        text,
        attachments: [],
        context,
        comments: [],
      });
      if (result.sessionId) useSessions.getState().putChat(result.sessionId, result);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSent(null);
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const optimisticChat = (patch: Partial<WorkspaceChat>) => {
    const current = useSessions.getState().chats[sessionId];
    if (current) useSessions.getState().putChat(sessionId, { ...current, ...patch });
  };

  const selectModel = (provider: LlmProviderView, model: string) => {
    if (!window.nisyro) return;
    const { effort, effortLevels } = llmModelSettings(provider, model);
    optimisticChat({
      effort: effort ?? null,
      effortLevels,
      providerId: provider.id,
      providerName: provider.name,
      model,
      modelUnavailable: false,
    });
    void agentClient['set-model']({ sessionId, providerId: provider.id, model })
      .catch((e: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.failed_to_switch_model'),
          description: errorMessage(e),
        }),
      )
      .finally(refresh);
  };

  const selectPermissionMode = (mode: PermissionMode) => {
    if (!window.nisyro) return;
    void agentClient['set-permission-mode']({ sessionId, mode })
      .catch((e: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.failed_to_switch_agent'),
          description: errorMessage(e),
        }),
      )
      .finally(refresh);
  };

  const selectEffort = (level: string) => {
    if (!window.nisyro) return;
    optimisticChat({ effort: level });
    void agentClient['set-effort']({ sessionId, level })
      .then(() => refresh())
      .catch((e: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.failed_to_switch_thinking'),
          description: errorMessage(e),
        }),
      );
  };

  const fork = async (entryId: string) => {
    const forked = await agentClient.fork({ sessionId, entryId });
    useSessions.getState().putChat(forked.sessionId!, forked);
    navigate({ page: 'chat', projectId: forked.projectId, sessionId: forked.sessionId! });
  };

  const refresh = () => {
    if (!window.nisyro) return;
    void agentClient['open-session']({ sessionId })
      .then((value) => useSessions.getState().putChat(sessionId, value))
      .catch(() => {});
  };

  return [
    attachSession,
    {
      chat,
      busy,
      setPrompt,
      setComments,
      attachments,
      addAttachmentView: (view: ChatMediaView) => addChatAttachment(sessionId, view),
      removeAttachment,
      error,
      clearError: () => setError(null),
      send,
      runGoal,
      stop,
      resume,
      stopTask,
      editLast,
      askAbout,
      selectModel,
      selectEffort,
      selectPermissionMode,
      fork: (entryId: string) => {
        if (!window.nisyro) return;
        void fork(entryId).catch((e: unknown) =>
          showToast({
            variant: 'error',
            title: i18nT('chat.branch_failed'),
            description: errorMessage(e),
          }),
        );
      },
      refresh,
    },
  ] as const;
}
