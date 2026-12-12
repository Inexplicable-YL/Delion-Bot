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
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成',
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
    enabled: !chat && Boolean(window.delionBot),
    queryFn: async () => {
      try {
        useSessions.getState().putChat(sessionId, await agentClient['open-session']({ sessionId }));
        const restored = await agentClient['take-restored-input']({ sessionId });
        if (restored) {
          restoreQueued(sessionId, restored);
          showToast({ variant: 'neutral', title: '上次未送达的消息已放回输入框' });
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
    if (!window.delionBot || !canSendInput(text, false, attachments.length, comments.length))
      return;
    const requested = sessionId;
    const hasImages = hasChatImages(text);
    const command = parseSessionCommand(hasImages ? stripChatImageTokens(text) : text);
    if (command) {
      if (busy && command.name !== 'goal') setError('运行中不能执行命令，请等待当前回答完成');
      else if (command.name === 'goal' && tokens?.length)
        setError('目标请使用纯文本，技能或连接器可在会话中另行发送');
      else if (hasImages) setError('命令不能附带图片，请先移除图片');
      else if (comments.length) setError('命令不能附带评论，请先移除评论');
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
      showToast({ variant: 'error', title: '发送失败', description: errorMessage(e) });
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
                title: `目标${goalStatus[goal.status]}`,
                description: goal.objective,
              }
            : {
                variant: 'neutral',
                title: '当前会话没有目标',
                description: '输入 /目标 和想要完成的任务，Agent 会持续推进并验证结果。',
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
    if (!window.delionBot) return;
    const requested = sessionId;
    const text = draft.prompt;
    if (attachments.length) {
      setError('命令不能附带文件，请先移除附件');
      return;
    }
    if (name === 'goal') return runGoal(args, draft);
    setError(null);
    if (name === 'new' || name === 'connector' || name === 'fork') {
      if (args) {
        setError('这个命令无需参数');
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
        setError('会话还没有可分支的回复');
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

  const stopTask = (taskId: string) => {
    void agentClient['stop-task']({ sessionId, taskId }).catch((e: unknown) =>
      showToast({ variant: 'error', title: '停止失败', description: errorMessage(e) }),
    );
  };

  const editLast = async (
    text: string,
    comments: ChatComment[] = [],
    tokens?: ChatTokenPosition[],
  ) => {
    if (!window.delionBot || busy) return;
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
        showToast({ variant: 'error', title: '重新生成失败', description: errorMessage(e) });
    } finally {
      setSent(null);
      setPending((count) => Math.max(0, count - 1));
    }
  };

  const askAbout = async (text: string, context: string[]) => {
    if (!window.delionBot) return;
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
    if (!window.delionBot) return;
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
        showToast({ variant: 'error', title: '切换模型失败', description: errorMessage(e) }),
      )
      .finally(refresh);
  };

  const selectPermissionMode = (mode: PermissionMode) => {
    if (!window.delionBot) return;
    void agentClient['set-permission-mode']({ sessionId, mode })
      .catch((e: unknown) =>
        showToast({ variant: 'error', title: '切换 Agent 权限失败', description: errorMessage(e) }),
      )
      .finally(refresh);
  };

  const selectEffort = (level: string) => {
    if (!window.delionBot) return;
    optimisticChat({ effort: level });
    void agentClient['set-effort']({ sessionId, level })
      .then(() => refresh())
      .catch((e: unknown) =>
        showToast({ variant: 'error', title: '切换思考强度失败', description: errorMessage(e) }),
      );
  };

  const fork = async (entryId: string) => {
    const forked = await agentClient.fork({ sessionId, entryId });
    useSessions.getState().putChat(forked.sessionId!, forked);
    navigate({ page: 'chat', projectId: forked.projectId, sessionId: forked.sessionId! });
  };

  const refresh = () => {
    if (!window.delionBot) return;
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
      stopTask,
      editLast,
      askAbout,
      selectModel,
      selectEffort,
      selectPermissionMode,
      fork: (entryId: string) => {
        if (!window.delionBot) return;
        void fork(entryId).catch((e: unknown) =>
          showToast({ variant: 'error', title: '分支失败', description: errorMessage(e) }),
        );
      },
      refresh,
    },
  ] as const;
}
