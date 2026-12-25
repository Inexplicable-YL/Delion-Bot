import { t as i18nT } from '../../../../core/protocol/i18n';
import { cn } from '../../../../ui/cn';
import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ChatBubbleLeftIcon,
  ClipboardDocumentCheckIcon,
  ChevronDownIcon,
  ClockIcon as History,
  EllipsisHorizontalIcon,
  FlagIcon,
  MinusIcon,
  QuestionMarkCircleIcon as MessageCircleQuestion,
  QueueListIcon,
} from '@heroicons/react/24/outline';
import type { TabId } from '../../../../core/protocol/workbench';
import { matchChatImageTokens } from '../../../../core/protocol/chat-input';
import type { ChatComment, WorkspaceChat } from '../../../../core/protocol/agent';
import { agentClient, chatClient, commandRepliesKey } from '../client';
import { Button } from '../../../../ui/Button';
import { IconButton } from '../../../../ui/IconButton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../../../ui/DropdownMenu';
import { ChatComposer } from '../composer/ChatComposer';
import { GoalBar } from '../composer/GoalBar';
import { TodoBar } from '../composer/TodoBar';
import { sessionTodos } from './session-todos';
import { MessageQueue } from '../composer/MessageQueue';
import { addChatReferenceFolder, useChatDrafts } from '../composer/drafts';
import { ChatPermissionRequest } from '../permission/ChatPermissionRequest';
import { AskCard } from '../../../../ui/agent/AskCard';
import { formatAskAnswer, pendingAsk } from '../thread/ask-card';
import { composerContext } from '../composer/composer-context';
import { ChatSessions } from '../session/ChatSessions';
import { useMessageQueues } from '../session/message-queue';
import { ChatThread } from '../thread/ChatThread';
import { ProjectSetup } from '../session/ProjectSetup';
import {
  NoReferenceEntries,
  useChatTabSource,
  type ReferenceEntry,
  type ReferenceSource,
} from '../ChatSource';
import { useChat, useChatDraft } from './use-chat';
import { referenceContext } from '../composer/reference-tokens';
import { useReferenceOptions } from '../composer/use-reference-options';
import { updateSession, useSessions, useSessionTitle } from '../session/sessions';
import { useWorkspaceStore } from '../../../workspace/view';
import { showToast } from '../../../../ui/Toast';
import { SidechatPanel } from '../session/SidechatPanel';
import { openSidechat, useSidechats } from '../session/sidechat-store';
import { errorMessage } from '../../../../core/protocol/contract';
import { BackgroundTasks } from '../../../../ui/agent/BackgroundTasks';
import { messageTasks, sessionTasks } from './session-tasks';
import { useTaskHistory } from './task-history';
import { formatDuration } from '../thread/ToolTimeline';
import { openSubagent } from '../thread/ToolViews';
import { ChatSessionMenu } from './ChatSessionMenu';

const chatGreetings = [
  'chat.when_you_are_ready',
  'chat.what_do_you_want',
  'chat.is_there_anything_you',
  'chat.where_do_we_start',
];

function parseChatTabId(tabId: string): string | null {
  if (!tabId.startsWith('chat:')) return null;
  const sessionId = tabId.slice('chat:'.length);
  return sessionId || null;
}

type SessionPicker = {
  sessions: { id: string; title: string }[];
  onSelect: (sessionId: string, expanded: boolean) => void;
};

export function ChatTab({
  tabId,
  floating = false,
  reveal,
  sessionPicker,
  initiallyExpanded = false,
  onCompactInset,
}: {
  tabId: TabId;
  groupId: string;
  floating?: boolean;
  reveal?: ChatComment;
  sessionPicker?: SessionPicker;
  initiallyExpanded?: boolean;
  onCompactInset?: (height: number) => void;
}) {
  const sessionId = parseChatTabId(tabId);
  const source = useChatTabSource();
  const projectId = useSessions((state) =>
    sessionId ? (state.chats[sessionId]?.projectId ?? null) : null,
  );
  const referenceSource = source.referenceSource;

  if (sessionId === null) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-center text-ui-body text-ink-2">
        {i18nT('chat.invalid_session_tag')}
      </div>
    );
  }
  return (
    <ChatSessionView
      key={sessionId}
      active={sessionId}
      floating={floating}
      reveal={reveal}
      sessionPicker={sessionPicker}
      initiallyExpanded={initiallyExpanded}
      onCompactInset={onCompactInset}
      onSaveNote={source.onSaveNote}
      projectId={projectId}
      referenceSource={referenceSource}
    />
  );
}

function ChatComposerArea({
  chat,
  chatState,
  messageBars,
  error,
  files,
  sessionId,
  hero = false,
  newSession,
  hideAgentActions = false,
  embedded = false,
  onSending,
}: {
  chat: WorkspaceChat | null;
  chatState: ReturnType<typeof useChat>[1];
  messageBars: ReactNode;
  error: string | null;
  files: ReferenceEntry[];
  sessionId: string;
  hero?: boolean;
  newSession: boolean;
  hideAgentActions?: boolean;
  embedded?: boolean;
  onSending?: () => void;
}) {
  const { navigate, workbench } = useChatTabSource();
  const { prompt, tokens, referenceFolders, comments = noComments } = useChatDraft(sessionId);
  const pushed = useSessions((state) => state.permissions[sessionId]);
  const { data: initialRequests } = useQuery({
    queryKey: ['chat', 'permission-requests', sessionId],
    queryFn: () => chatClient.permissionRequests(sessionId),
    enabled: Boolean(chat) && pushed === undefined && Boolean(window.nisyro),
  });
  const request = (pushed ?? initialRequests)?.[0];
  const referenceOptions = useReferenceOptions(files, chat, referenceFolders);
  const references = referenceContext(prompt, referenceOptions);
  const projectId = chat?.projectId ?? null;
  const project = useWorkspaceStore(
    (state) => state.workspace.entries.find((entry) => entry.id === projectId) ?? null,
  );
  const context = composerContext(chat, project, chatState.busy);
  const switchProject = useMutation({
    mutationFn: async ({
      nextProjectId,
    }: {
      previousProjectId: string | null;
      nextProjectId: string | null;
    }) => {
      await chatClient.move({ id: sessionId, projectId: nextProjectId });
      return agentClient['open-session']({ sessionId });
    },
    onSuccess: (moved, { previousProjectId }) => {
      const sessions = useSessions.getState();
      sessions.putChat(sessionId, moved);
      void Promise.all([
        sessions.refresh(previousProjectId),
        sessions.refresh(moved.projectId),
      ]).catch(() => {});
      if (previousProjectId !== null) workbench.close(`chat:${sessionId}`);
      navigate({ page: 'chat', projectId: moved.projectId, sessionId });
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.failed_to_switch_projects'),
        description: errorMessage(cause),
      }),
  });
  const ask = chat ? pendingAsk(chat.messages, chatState.busy) : null;
  if (request && request.kind !== 'full')
    return (
      <div className="mx-auto w-full max-w-reading shrink-0">
        {messageBars}
        <ChatPermissionRequest
          floating={embedded}
          key={request.id}
          request={request}
          sessionId={sessionId}
        />
      </div>
    );

  if (ask)
    return (
      <div className="mx-auto w-full max-w-reading shrink-0">
        {messageBars}
        <AskCard
          floating={embedded}
          groups={ask.groups}
          key={ask.id}
          onSubmit={(answers) => chatState.askAbout(formatAskAnswer(ask.groups, answers), [])}
        />
      </div>
    );

  return (
    <div className="mx-auto w-full max-w-reading shrink-0">
      {request && (
        <ChatPermissionRequest key={request.id} request={request} sessionId={sessionId} />
      )}
      {messageBars}
      <ChatComposer
        hero={hero}
        newSession={newSession}
        sessionId={sessionId}
        embedded={embedded}
        hideAgentActions={hideAgentActions}
        attachments={chatState.attachments}
        comments={comments}
        onCommentsChange={chatState.setComments}
        busy={chatState.busy}
        configured={Boolean(chat?.configured)}
        context={context}
        projectId={projectId}
        effort={chat?.effort ?? null}
        effortLevels={chat?.effortLevels ?? []}
        model={chat?.model ?? ''}
        modelUnavailable={chat?.modelUnavailable ?? false}
        providerId={chat?.providerId ?? null}
        onAddAttachmentView={chatState.addAttachmentView}
        onAddReferenceFolder={
          chat && !project?.remoteId ? (path) => addChatReferenceFolder(sessionId, path) : undefined
        }
        onChange={chatState.setPrompt}
        tokens={tokens}
        onEffortSelect={chatState.selectEffort}
        onModelSelect={chatState.selectModel}
        onRemoveAttachment={chatState.removeAttachment}
        contextUsage={chat?.contextUsage ?? null}
        onSelectProject={
          context && !chat?.subagent
            ? (nextProjectId) =>
                switchProject.mutate({ previousProjectId: context.projectId, nextProjectId })
            : undefined
        }
        projectSwitching={switchProject.isPending}
        onSend={(mode) => {
          if (!switchProject.isPending) void chatState.send(references, onSending, mode);
        }}
        onStop={chatState.stop}
        onResume={chat?.resumeId && !chat.compacting ? () => void chatState.resume() : undefined}
        permissionMode={chat?.subagent ? null : (chat?.permissionMode ?? null)}
        onPermissionMode={chatState.selectPermissionMode}
        referenceOptions={referenceOptions}
        notice={error}
        onDismissNotice={chatState.clearError}
        value={prompt}
      />
    </div>
  );
}

const noComments: ChatComment[] = [];

function ChatSessionView({
  active,
  floating,
  reveal,
  sessionPicker,
  initiallyExpanded,
  onCompactInset,
  projectId,
  referenceSource,
  onSaveNote,
}: {
  active: string;
  floating: boolean;
  reveal?: ChatComment;
  sessionPicker?: SessionPicker;
  initiallyExpanded: boolean;
  onCompactInset?: (height: number) => void;
  projectId: string | null;
  referenceSource?: ReferenceSource;
  onSaveNote?: (text: string) => void;
}) {
  const { navigate, workbench } = useChatTabSource();
  const onOpenSource = (key: string) => {
    if (!key.endsWith('/')) {
      workbench.openDocument(key);
      return;
    }
    void chatClient
      .openReferenceDirectory({ sessionId: active, path: key })
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.open_failed'),
          description: errorMessage(cause),
        }),
      );
  };
  const startNewChat = () => navigate({ page: 'chat', projectId });
  const openSession = (id: string) => navigate({ page: 'chat', projectId, sessionId: id });
  const [attachSession, chatState] = useChat(active, referenceSource);
  const { chat, busy, editLast, fork, askAbout } = chatState;
  const draftCardCount = useChatDrafts(({ drafts }) => {
    const draft = floating ? drafts[active] : undefined;
    return draft ? (draft.comments?.length ?? 0) + matchChatImageTokens(draft.prompt).length : 0;
  });
  const cardCount = floating ? draftCardCount + chatState.attachments.length : 0;
  const { data: commandReplies } = useQuery({
    queryKey: commandRepliesKey(active),
    queryFn: () => chatClient.localCommandReplies(active),
    enabled: chat !== null,
  });
  const project = useWorkspaceStore((state) =>
    state.workspace.entries.find((entry) => entry.id === projectId),
  );
  const [greeting] = useState(
    () => chatGreetings[Math.floor(Math.random() * chatGreetings.length)],
  );
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [floatingMode, setFloatingMode] = useState<'compact' | 'expanded' | 'minimized'>(
    initiallyExpanded ? 'expanded' : 'compact',
  );
  const [lastInput, setLastInput] = useState({ reveal, cardCount });
  const bubbleRef = useRef<HTMLButtonElement>(null);
  const sessionTitle = useSessionTitle(floating ? active : null);
  const floatingExpanded = floatingMode === 'expanded';
  const compact = floating && !floatingExpanded;
  const goal = chat?.goal?.status !== 'complete' ? chat?.goal : undefined;
  const hasQueuedMessages = useMessageQueues((state) => Boolean(state[active]?.items.length));
  const sidechatOpen = useSidechats((state) => Boolean(state.views[active]));
  const sidechatExpanded = useSidechats(
    (state) => Boolean(state.views[active]) && !state.collapsed[active],
  );
  const sidechatFromQuote = (quote: string) => void openSidechat(active, { quote });
  const subagent = chat?.subagent;
  const compacted = chat?.messages[0]?.compacted === true;
  const liveTranscript = useSessions((state) => state.compacted[active]);
  const { data: transcript } = useQuery({
    queryKey: ['chat', 'compaction-history', active, liveTranscript?.entryId],
    queryFn: async () => {
      const transcript = await chatClient.compactionHistory(active);
      return transcript && { ...transcript, tasks: messageTasks(transcript.history) };
    },
    enabled: compacted,
    gcTime: 0,
    placeholderData: (previous) => previous,
  });
  const messagesAfterCompaction =
    transcript &&
    (liveTranscript?.entryId === transcript.entryId ? liveTranscript : transcript).messages;
  const { data: taskHistory } = useQuery({
    queryKey: ['chat', 'task-history', active, chat?.revision],
    queryFn: () => chatClient.taskHistory(active),
    gcTime: 0,
    enabled: !floating && chat !== null && Boolean(window.nisyro),
    placeholderData: (previous) => previous,
  });
  const clearedBefore = useTaskHistory((state) => state.clearedBefore[active]);
  const history = compacted ? transcript?.history : undefined;
  const todos =
    chat && sessionTodos((compacted && messagesAfterCompaction) || chat.messages, history);
  const tasks = chat
    ? sessionTasks(chat, compacted ? transcript?.tasks : undefined, taskHistory, clearedBefore)
    : [];
  const conversation =
    chat &&
    (busy || chat.messages.length > 0 || commandReplies?.length || chat.running || subagent);
  if (reveal !== lastInput.reveal || cardCount !== lastInput.cardCount) {
    setLastInput({ reveal, cardCount });
    if (floating && (cardCount > lastInput.cardCount || (reveal && reveal !== lastInput.reveal))) {
      if (conversation) setFloatingMode('expanded');
      else if (floatingMode === 'minimized') setFloatingMode('compact');
    }
  }
  const floatingTitle =
    sessionTitle ||
    sessionPicker?.sessions.find((session) => session.id === active)?.title ||
    subagent?.description ||
    (conversation ? i18nT('chat.chat') : i18nT('chat.new_chat'));
  const showProjectSetup = !floating && chat && project?.kind === 'project' && !conversation;

  const ReferenceEntries = referenceSource?.Entries ?? NoReferenceEntries;
  const withReferences = (render: (files: ReferenceEntry[]) => ReactNode) => (
    <ReferenceEntries
      cwd={chat?.cwd ?? null}
      projectId={chat?.projectId ?? null}
      sessionId={chat?.sessionId ?? null}
    >
      {render}
    </ReferenceEntries>
  );

  const composer = (hero: boolean) =>
    withReferences((files) => (
      <ChatComposerArea
        chat={chat}
        chatState={chatState}
        messageBars={
          <div hidden={compact}>
            {goal && (
              <GoalBar
                key={goal.objective}
                goal={goal}
                embedded={floating}
                onCommand={chatState.runGoal}
              />
            )}
            {todos && <TodoBar key={active} list={todos} embedded={floating} />}
            <MessageQueue sessionId={active} embedded={floating} />
          </div>
        }
        error={chatState.error}
        files={files}
        sessionId={active}
        hero={hero}
        newSession={!conversation}
        embedded={floating}
        hideAgentActions={Boolean(showProjectSetup)}
        onSending={floating && !conversation ? () => setFloatingMode('expanded') : undefined}
      />
    ));

  const modelSetup = chat && !chat.configured && (
    <div className="flex flex-wrap items-center gap-2 pb-3 text-ui-callout text-ink-2">
      <span>{i18nT('chat.after_configuring_the_model')}</span>
      <Button
        size="sm"
        variant="accent"
        onClick={() => navigate({ page: 'settings', section: 'providers' })}
      >
        {i18nT('chat.configure_model')}
      </Button>
    </div>
  );

  const measureCompactPanel = (panel: HTMLDivElement | null) => {
    if (!panel || !onCompactInset || !floating || floatingMode !== 'compact') return;
    const measure = () => {
      const bottom = parseFloat(getComputedStyle(panel).bottom) || 0;
      onCompactInset(Math.ceil(panel.getBoundingClientRect().height + bottom));
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(panel);
    return () => {
      observer?.disconnect();
      onCompactInset(0);
    };
  };

  const panel = (
    <div
      ref={measureCompactPanel}
      role={floating ? 'region' : undefined}
      aria-label={
        floating ? i18nT('chat.floating_dialogue', { value0: floatingTitle }) : i18nT('chat.chat')
      }
      data-prompt-menu-scope=""
      className={cn(
        'flex min-h-0 min-w-0 flex-col @container',
        floating
          ? 'absolute inset-x-app-inset bottom-app-inset z-drawer mx-auto max-w-floating-chat rounded-floating-chat bg-surface shadow-raised touch:rounded-floating-chat-touch in-data-wallpaper:glass-thick'
          : 'chat-surface relative flex-1',
        floating && floatingExpanded && 'h-floating-chat-height',
        floating && floatingMode === 'minimized' && 'hidden',
      )}
    >
      {floating ? (
        <header
          className="flex shrink-0 items-center gap-2 p-floating-chat-inset touch:p-floating-chat-inset-touch"
          data-prompt-menu-header="floating"
        >
          <IconButton
            aria-expanded={floatingExpanded}
            aria-label={
              floatingExpanded
                ? i18nT('chat.close_session_history')
                : i18nT('chat.expand_session_history')
            }
            className="rounded-pill"
            title={
              floatingExpanded
                ? i18nT('chat.close_session_history')
                : i18nT('chat.expand_session_history')
            }
            onClick={() => setFloatingMode(floatingExpanded ? 'compact' : 'expanded')}
          >
            <MinusIcon />
          </IconButton>
          {sessionPicker ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label={i18nT('chat.select_session', {
                    value0: floatingTitle,
                  })}
                  className="mr-auto min-w-0 shrink justify-start gap-1 text-ui-body touch:text-ui-input-touch"
                  size="default"
                  title={floatingTitle}
                  variant="ghost"
                >
                  <span className="min-w-0 truncate">{floatingTitle}</span>
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-64 overflow-y-auto">
                <DropdownMenuRadioGroup value={active}>
                  {!sessionPicker.sessions.some(({ id }) => id === active) && (
                    <DropdownMenuRadioItem
                      value={active}
                      onSelect={() => sessionPicker.onSelect(active, floatingExpanded)}
                    >
                      <span className="truncate" title={floatingTitle}>
                        {floatingTitle}
                      </span>
                    </DropdownMenuRadioItem>
                  )}
                  {sessionPicker.sessions.map(({ id, title }) => (
                    <DropdownMenuRadioItem
                      key={id}
                      value={id}
                      onSelect={() => sessionPicker.onSelect(id, floatingExpanded)}
                    >
                      <span className="truncate" title={title || i18nT('chat.new_chat')}>
                        {title || i18nT('chat.new_chat')}
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span
              className="min-w-0 flex-1 truncate text-ui-body text-ink-2 touch:text-ui-input-touch"
              title={floatingTitle}
            >
              {floatingTitle}
            </span>
          )}
          {compact && goal && (
            <IconButton
              aria-label={i18nT('chat.expand_to_view_goals')}
              title={i18nT('chat.expand_to_view_goals')}
              onClick={() => setFloatingMode('expanded')}
            >
              <FlagIcon />
            </IconButton>
          )}
          {compact && todos && (
            <IconButton
              aria-label={i18nT('chat.todo_expand')}
              title={i18nT('chat.todo_expand')}
              onClick={() => setFloatingMode('expanded')}
            >
              <ClipboardDocumentCheckIcon />
            </IconButton>
          )}
          {compact && hasQueuedMessages && (
            <IconButton
              aria-label={i18nT('chat.expand_to_view_queued')}
              title={i18nT('chat.expand_to_view_queued')}
              onClick={() => setFloatingMode('expanded')}
            >
              <QueueListIcon />
            </IconButton>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={i18nT('chat.floating_dialogue_options')}
                title={i18nT('chat.floating_dialogue_options')}
              >
                <EllipsisHorizontalIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="top"
              onCloseAutoFocus={(event) => {
                const bubble = bubbleRef.current;
                if (!bubble) return;
                event.preventDefault();
                bubble.focus();
              }}
            >
              <DropdownMenuItem onSelect={() => setFloatingMode('minimized')}>
                <MinusIcon />
                {i18nT('chat.minimize_floating_dialogue')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
      ) : (
        <div
          data-prompt-menu-header=""
          className="flex min-h-toolbar shrink-0 items-center gap-1 px-app"
        >
          <IconButton
            aria-label={i18nT('chat.historical_dialogue')}
            onClick={() => setSessionsOpen(true)}
            title={i18nT('chat.historical_dialogue')}
          >
            <History />
          </IconButton>
          <IconButton
            aria-label={i18nT('chat.new_chat')}
            onClick={startNewChat}
            title={i18nT('chat.new_chat')}
          >
            <ChatBubbleLeftIcon />
          </IconButton>
          <div className="flex-1" />
          {tasks.length > 0 && (
            <BackgroundTasks
              tasks={tasks}
              onClearFinished={(kind) => useTaskHistory.getState().clearFinished(active, kind)}
              formatElapsed={formatDuration}
              onOpenSubagent={(taskId) => void openSubagent(taskId, navigate)}
              onStop={chatState.stopTask}
            />
          )}
          <ChatSessionMenu
            sessionId={active}
            history={history}
            messages={(compacted ? messagesAfterCompaction : chat?.messages) ?? []}
            canDownload={Boolean(
              window.nisyro && chat?.messages.length && !busy && !chat.running && !chat.compacting,
            )}
            project={project}
          />
          {conversation && !subagent && (
            <IconButton
              aria-expanded={sidechatExpanded}
              aria-label={i18nT('chat.ask_a_question')}
              className="aria-expanded:bg-selected aria-expanded:text-ink"
              onClick={() => {
                if (sidechatOpen) useSidechats.getState().setCollapsed(active, sidechatExpanded);
                else void openSidechat(active);
              }}
              title={i18nT('chat.side_question_ask_about')}
            >
              <MessageCircleQuestion />
            </IconButton>
          )}
        </div>
      )}
      {!floating && conversation && modelSetup}
      {conversation && (!floating || floatingExpanded) && (
        <ChatThread
          chat={chat}
          commandReplies={commandReplies}
          compactionHistory={history}
          messagesAfterCompaction={compacted ? (messagesAfterCompaction ?? undefined) : undefined}
          onAskImage={subagent ? undefined : askAbout}
          onEditLast={subagent ? undefined : (...args) => void editLast(...args)}
          onFork={subagent ? undefined : fork}
          onSidechat={subagent ? undefined : sidechatFromQuote}
          onOpenSource={onOpenSource}
          onOpenSession={openSession}
          onSaveNote={onSaveNote}
        />
      )}
      {!conversation && floatingExpanded && <div className="flex-1" />}
      {!conversation && !floating && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-app py-app">
          <div className="mx-auto my-auto grid w-full max-w-reading shrink-0 gap-6">
            <h1 className="wrap-anywhere text-center text-ui-large-title text-ink">
              {projectId === null ? i18nT(greeting ?? '') : project?.name}
            </h1>
            {composer(true)}
            {modelSetup}
            {showProjectSetup && (
              <ProjectSetup key={project.id} project={project} onOpenSession={openSession} />
            )}
          </div>
        </div>
      )}
      {!subagent &&
        (floating ? (
          <div
            className="flex min-h-floating-chat-row shrink-0 flex-col justify-center"
            onFocus={(event) => {
              if (conversation && event.target.matches('[contenteditable="true"]'))
                setFloatingMode('expanded');
            }}
          >
            {modelSetup && <div className="px-app pt-2">{modelSetup}</div>}
            {composer(false)}
          </div>
        ) : (
          conversation && <div className="shrink-0 px-app pb-app">{composer(false)}</div>
        ))}
      {sidechatOpen &&
        withReferences((files) => (
          <SidechatPanel
            onOpenSource={onOpenSource}
            onOpenSession={openSession}
            parentId={active}
            files={files}
            flushReference={referenceSource?.flushReference}
            remote={Boolean(project?.remoteId)}
          />
        ))}
      {!floating && (
        <ChatSessions
          currentSessionId={active}
          onDeleteSession={(id) => {
            void updateSession(id, { archived: true })
              .then(() => {
                workbench.close(`chat:${id}`);
              })
              .catch((error: unknown) => {
                showToast({
                  variant: 'error',
                  title: i18nT('chat.couldn_t_archive'),
                  description: errorMessage(error),
                });
              });
          }}
          onOpenChange={setSessionsOpen}
          onOpenSession={openSession}
          open={sessionsOpen}
          projectId={projectId}
        />
      )}
    </div>
  );

  return (
    <div className="contents" ref={attachSession}>
      {panel}
      {floating && floatingMode === 'minimized' && (
        <IconButton
          ref={bubbleRef}
          size="lg"
          className="absolute right-app bottom-3 z-drawer size-control-lg rounded-full bg-surface shadow-raised hover:bg-hover-strong in-data-wallpaper:glass-thick"
          aria-label={i18nT('chat.restore_floating_conversation')}
          title={floatingTitle}
          onClick={() => setFloatingMode('compact')}
        >
          <ChatBubbleLeftIcon />
        </IconButton>
      )}
    </div>
  );
}
