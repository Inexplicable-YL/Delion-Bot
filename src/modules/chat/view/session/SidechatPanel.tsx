import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import {
  ArrowTopRightOnSquareIcon as SquareArrowOutUpRight,
  ChatBubbleOvalLeftEllipsisIcon as MessageCircleDashed,
  ChevronDownIcon as ChevronDown,
  ChevronUpIcon as ChevronUp,
  QuestionMarkCircleIcon as MessageCircleQuestion,
  XMarkIcon as X,
} from '@heroicons/react/24/outline';
import type { WorkspaceChat } from '../../../../core/protocol/agent';
import { agentClient } from '../client';
import { EmptyState } from '../../../../ui/EmptyState';
import { IconButton } from '../../../../ui/IconButton';
import { showToast } from '../../../../ui/Toast';
import { cn } from '../../../../ui/cn';
import { useChatTabSource } from '../ChatSource';
import { useSessions } from './sessions';
import { ChatComposer } from '../composer/ChatComposer';
import { ChatThread } from '../thread/ChatThread';
import type { ReferenceEntry, ReferenceSource } from '../ChatSource';
import { addChatReferenceFolder, emptyDraft, useChatDrafts } from '../composer/drafts';
import { referenceContext } from '../composer/reference-tokens';
import { useReferenceOptions } from '../composer/use-reference-options';
import { releaseChatMedia } from '../reply/media';
import { useChatAttachments } from '../composer/use-chat-attachments';
import { sidechatDraftKey, useSidechats } from './sidechat-store';
import { canSendInput } from '../tab/use-chat';
import { errorMessage } from '../../../../core/protocol/contract';

type Motion = 'enter' | 'expand' | 'collapse' | 'close' | null;

export function SidechatPanel({
  parentId,
  files,
  flushReference,
  onOpenSource,
  onOpenSession,
  remote,
}: {
  parentId: string;
  files: ReferenceEntry[];
  flushReference?: ReferenceSource['flushReference'];
  onOpenSource?: (key: string) => void;
  onOpenSession: (id: string) => void;
  remote: boolean;
}) {
  const { navigate } = useChatTabSource();
  const view = useSidechats((state) => state.views[parentId]);
  const collapsed = useSidechats((state) => state.collapsed[parentId] ?? false);
  const parent = useSessions((state) => state.chats[parentId] ?? null);
  const key = sidechatDraftKey(parentId);
  const draft = useChatDrafts((state) => state.drafts[key] ?? emptyDraft);
  const { attachments, update: setAttachments, release } = useChatAttachments();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entered = useSidechats((state) => state.entered[parentId] ?? false);
  const [motion, setMotion] = useState<Motion>(() => (entered ? null : 'enter'));
  const referenceOptions = useReferenceOptions(files, parent, draft.referenceFolders);

  const [attach] = useState(() => (element: HTMLDivElement | null) => {
    if (element) return release;
  });

  const thread: WorkspaceChat | null =
    view && parent
      ? {
          ...parent,
          sessionId: null,
          messages: view.messages,
          running: view.running,
          activeTool: view.activeTool,
          compacting: false,
        }
      : null;
  if (!view || !parent || !thread) return null;
  const busy = pending || view.running;

  const resume = async () => {
    if (busy || !view.resumeId) return;
    setPending(true);
    setError(null);
    try {
      await agentClient['resume-sidechat']({ parentId, resumeId: view.resumeId });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  const send = async () => {
    const currentDraft = useChatDrafts.getState().drafts[key] ?? emptyDraft;
    const { prompt, tokens, comments = [] } = currentDraft;
    if (!window.nisyro || busy || !canSendInput(prompt, false, attachments.length, comments.length))
      return;
    const references = referenceContext(prompt, referenceOptions);
    const files = references.filter((ref) => !ref.session);
    const sessions = references.flatMap((ref) =>
      ref.session ? [{ id: ref.key, title: ref.title }] : [],
    );
    const flushDrafts = async () => {
      for (const ref of files)
        if (!ref.key.startsWith('source:') && !ref.key.endsWith('/'))
          await flushReference?.(ref.key);
    };
    try {
      await flushDrafts();
    } catch (e) {
      setError(errorMessage(e));
      return;
    }
    const sent = attachments;
    setPending(true);
    setError(null);
    useChatDrafts.getState().clear(key);
    setAttachments([]);
    try {
      useSidechats.getState().put(
        await agentClient['ask-sidechat']({
          parentId,
          text: prompt,
          tokens,
          attachments: sent.map((item) => item.id),
          context: files.map((ref) => ref.key),
          ...(sessions.length ? { sessions } : {}),
          comments,
        }),
      );
    } catch (e) {
      setError(errorMessage(e));
      if (
        !useSidechats
          .getState()
          .views[parentId]?.messages.some((m) => m.role === 'user' && m.content === prompt)
      ) {
        useChatDrafts.getState().update(key, currentDraft);
        setAttachments(sent);
      }
    }
    setPending(false);
  };

  const close = () => {
    useChatDrafts.getState().clear(key);
    void agentClient['close-sidechat']({ parentId }).catch(() => {});
    useSidechats.getState().forget(parentId);
  };

  const keep = () => {
    void agentClient['keep-sidechat']({ parentId })
      .then((chat) => {
        useChatDrafts.getState().clear(key);
        useSidechats.getState().forget(parentId);
        useSessions.getState().putChat(chat.sessionId!, chat);
        navigate({ page: 'chat', projectId: chat.projectId, sessionId: chat.sessionId! });
      })
      .catch((e: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.retention_aside_failed'),
          description: errorMessage(e),
        }),
      );
  };

  const title = (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-subhead text-ink-2">
      <MessageCircleQuestion className="size-4 shrink-0" />
      <span className="truncate">{i18nT('chat.side_question_not_retained')}</span>
      {view.running && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-success" />}
    </span>
  );

  const pill = (
    <button
      aria-hidden={!collapsed || undefined}
      aria-label={i18nT('chat.expand_side_questions')}
      className={cn(
        'absolute right-3 top-12 z-drawer popup-surface flex h-8 origin-top-right items-center gap-1.5 rounded-full border border-dashed border-line-strong bg-surface px-3 shadow-raised transition-colors hover:bg-hover-strong',
        motion === 'collapse' && 'animate-pill-in',
        motion === 'expand' && 'pointer-events-none animate-pill-out',
      )}
      onClick={() => {
        setMotion('expand');
        useSidechats.getState().setCollapsed(parentId, false);
      }}
      tabIndex={collapsed ? undefined : -1}
      type="button"
    >
      {title}
      <ChevronDown className="size-4 text-ink-2" />
    </button>
  );

  if (collapsed && motion !== 'collapse')
    return (
      <div className="contents" ref={attach}>
        {pill}
      </div>
    );

  const animation = {
    expand: 'panel-grow 220ms var(--ease-out-strong) both',
    collapse: 'panel-shrink 180ms var(--ease-out-strong) both',
  };

  return (
    <div className="contents" ref={attach}>
      {(motion === 'collapse' || motion === 'expand') && pill}
      <section
        aria-label={i18nT('chat.ask_a_question')}
        data-prompt-menu-scope=""
        className={cn(
          'absolute right-3 top-12 z-drawer popup-surface flex sidechat-height sidechat-width origin-top-right flex-col rounded-window border border-dashed border-line-strong bg-surface shadow-raised',
          motion === 'enter' && 'animate-slide-in-right',
          motion === 'close' && 'animate-slide-out-right',
          motion === 'collapse' && 'pointer-events-none',
        )}
        onAnimationEnd={(event) => {
          if (event.target !== event.currentTarget) return;
          useSidechats.getState().markEntered(parentId);
          if (motion === 'collapse') useSidechats.getState().setCollapsed(parentId, true);
          if (motion === 'close') close();
          setMotion(null);
        }}
        style={
          motion === 'expand' || motion === 'collapse'
            ? { animation: animation[motion] }
            : undefined
        }
      >
        <header
          className="flex h-9 shrink-0 items-center gap-1 pl-3 pr-1.5"
          data-prompt-menu-header="floating"
        >
          {title}
          <IconButton
            aria-label={i18nT('chat.keep_as_new_session')}
            disabled={busy || view.messages.length === 0}
            onClick={keep}
            title={i18nT('chat.keep_as_new_session')}
          >
            <SquareArrowOutUpRight />
          </IconButton>
          <div className="flex-1" />
          <IconButton
            aria-label={i18nT('chat.put_aside_the_aside')}
            onClick={() => setMotion('collapse')}
            title={i18nT('chat.collapse')}
          >
            <ChevronUp />
          </IconButton>
          <IconButton
            aria-label={i18nT('chat.close_aside')}
            onClick={() => setMotion('close')}
            title={i18nT('chat.close_content_is_not')}
          >
            <X />
          </IconButton>
        </header>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {view.messages.length > 0 ? (
            <ChatThread
              chat={thread}
              draftKey={key}
              fileSessionId={parentId}
              onOpenSource={onOpenSource}
              onOpenSession={onOpenSession}
            />
          ) : (
            <EmptyState
              className="flex-1"
              icon={MessageCircleDashed}
              title={i18nT('chat.just_a_casual_question')}
            />
          )}
        </div>
        <div className="shrink-0 p-2">
          <ChatComposer
            attachments={attachments}
            busy={busy}
            comments={draft.comments ?? []}
            configured={parent.configured}
            effort={parent.effort}
            effortLevels={parent.effortLevels}
            model={parent.model}
            modelUnavailable={parent.modelUnavailable}
            notice={error}
            projectId={parent.projectId}
            onAddAttachmentView={(staged) =>
              setAttachments((current) =>
                current.some((item) => item.id === staged.id) ? current : [...current, staged],
              )
            }
            onAddReferenceFolder={remote ? undefined : (path) => addChatReferenceFolder(key, path)}
            onChange={(update, tokens) => {
              const state = useChatDrafts.getState();
              state.update(key, {
                prompt: update((state.drafts[key] ?? emptyDraft).prompt),
                ...(tokens && { tokens }),
              });
            }}
            onCommentsChange={(comments) => useChatDrafts.getState().update(key, { comments })}
            onDismissNotice={() => setError(null)}
            onEffortSelect={() => {}}
            onModelSelect={() => {}}
            onRemoveAttachment={(id) => {
              setAttachments((current) => current.filter((item) => item.id !== id));
              releaseChatMedia([id]);
            }}
            onSend={() => void send()}
            onResume={view.resumeId ? () => void resume() : undefined}
            onStop={() => void agentClient['cancel-sidechat']({ parentId }).catch(() => {})}
            providerId={parent.providerId}
            referenceOptions={referenceOptions}
            sessionId={parentId}
            sidechat
            value={draft.prompt}
            tokens={draft.tokens}
          />
        </div>
      </section>
    </div>
  );
}
