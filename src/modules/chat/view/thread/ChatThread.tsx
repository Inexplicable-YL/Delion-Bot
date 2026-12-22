import { intlDateTimeFormat, t as i18nT, translate } from '../../../../core/protocol/i18n';
import { useChatDisplay } from '../display-settings';
import { memo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownIcon as ArrowDown,
  ArrowPathIcon as ArrowPath,
  ChevronUpIcon,
  ClockIcon as Clock,
  DocumentTextIcon as FileText,
  EllipsisHorizontalIcon as Ellipsis,
  PencilIcon as Pencil,
  PencilSquareIcon as NotebookPen,
} from '@heroicons/react/24/outline';
import { BranchIcon } from '../../../../ui/BranchIcon';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../../../../ui/DropdownMenu';
import {
  AssistantMessage as AssistantMessageFrame,
  CompactionDivider,
  CopyAction,
  ErrorCard,
  ExtensionMessage,
  MessageActions,
  MessageChip,
  MessageChips,
  MessageComments,
  UserBubble,
  UserMessage as UserMessageFrame,
  UserMessageEditor,
} from '../../../../ui/agent/Message';
import type { ChatComment, WorkspaceChat } from '../../../../core/protocol/agent';
import type { CompactionHistoryMessage, LocalCommandReply } from '../../contract';
import {
  chatImageToken,
  chatInputLabel,
  stripChatImageTokens,
  type ChatTokenPosition,
} from '../../../../core/protocol/chat-input';
import { ComposerEditor, type ComposerEditorHandle } from '../composer/ComposerEditor';
import { ChatReferenceToken } from '../composer/PromptToken';
import { isFinalReply } from '../../../../core/protocol/chat-turn';
import { IconButton } from '../../../../ui/IconButton';
import { useNow } from '../../../../ui/use-now';
import { Shimmer } from '../../../../ui/Shimmer';
import { useChatTabSource } from '../ChatSource';
import { ReplyTrace, TaskNoticeStep, type ChatParts } from './ToolTimeline';
import { ChatMarkdown } from './Markdown';
import { ReplyCommentLayer } from '../reply/ReplyComment';
import { fetchChatMediaPreview, getChatMediaPreview } from '../reply/media';
import { TurnChangesCard } from './TurnChangesCard';
import { ReplySources } from '../reply/ReplySources';
import { ReplyImageContext, useReplyImageContext } from '../reply/ReplyImageContext';
import { ImageQuestionForm, ImageViewer } from '../reply/ReplyImageViewer';
import { chatMediaUrl } from '../reply/reply-images';
import { chatClient } from '../client';
import { fileLinkKey, matchReferenceTokens, sourceReferences } from '../composer/reference-tokens';
import { useWorkspaceStore } from '../../../workspace/view';
import { siteCardPlacements } from './site-cards';

function MessageImage({ id, name }: { id: string; name: string }) {
  const { data: url } = useQuery({
    queryKey: ['chat', 'media', id],
    queryFn: () => fetchChatMediaPreview(id),
    initialData: getChatMediaPreview(id),
    staleTime: Infinity,
  });
  const ask = useReplyImageContext()?.ask;
  const [viewing, setViewing] = useState(false);
  const title = name || i18nT('chat.pictures_2');
  return url ? (
    <>
      <button
        aria-label={i18nT('chat.zoom_in_to_view', { value0: title })}
        className="cursor-zoom-in"
        onClick={() => setViewing(true)}
        title={name || undefined}
        type="button"
      >
        <img
          alt={name}
          className="size-20 rounded-card border border-line border-line/60 object-cover"
          src={url}
        />
      </button>
      {viewing && (
        <ImageViewer
          footer={
            ask && (
              <ImageQuestionForm
                label={i18nT('chat.inquiry_about', {
                  value0: title,
                })}
                onAsk={async (question) => {
                  setViewing(false);
                  void ask(
                    `${question}
${chatImageToken(id, name)}`,
                    [],
                  );
                }}
              />
            )
          }
          images={[{ src: chatMediaUrl(id), title, mediaId: id }]}
          index={0}
          onClose={() => setViewing(false)}
          onDownload={() => chatClient.saveChatImage({ id, name: title })}
        />
      )}
    </>
  ) : (
    <span
      className="grid size-20 place-items-center rounded-card border border-line border-line/60 bg-inset text-ui-subhead text-ink-2"
      title={name || undefined}
    >
      {i18nT('chat.pictures_2')}
    </span>
  );
}

function ScheduledBubble({ scheduled }: { scheduled: NonNullable<ThreadMessage['scheduled']> }) {
  return (
    <div
      data-user-bubble
      className="flex max-w-message items-center gap-2 rounded-card border border-dashed border-line-strong bg-field px-3.5 py-2 text-ui-chat-body text-ink"
    >
      <Clock aria-hidden className="size-4 shrink-0" />
      <span className="shrink-0">
        {scheduled.manual
          ? i18nT('chat.automated_tasks_run_manually')
          : i18nT('chat.automate_tasks')}
      </span>
      <span className="min-w-0 truncate">{scheduled.title}</span>
    </div>
  );
}

function UserMessage({
  message,
  onOpenSource,
  onOpenSession,
  onEdit,
  editable,
}: {
  message: ThreadMessage;
  onOpenSource: ((key: string) => void) | undefined;
  onOpenSession: ((id: string) => void) | undefined;
  onEdit: (text: string, tokens?: ChatTokenPosition[]) => void;
  editable: boolean;
}) {
  const plainText = useChatDisplay((state) => state.plainText);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(message.content);
  const [draftTokens, setDraftTokens] = useState(message.tokens ?? []);
  const editRef = useRef<ComposerEditorHandle | null>(null);
  if (message.localCommand) {
    return (
      <UserMessageFrame>
        <UserBubble>
          <p className="whitespace-pre-wrap">{message.content}</p>
        </UserBubble>
      </UserMessageFrame>
    );
  }
  if (message.scheduled) {
    return (
      <UserMessageFrame>
        <ScheduledBubble scheduled={message.scheduled} />
      </UserMessageFrame>
    );
  }
  const confirmEdit = () => {
    const tokens = (message.images ?? [])
      .map((image) => chatImageToken(image.id, image.name))
      .join('\n');
    const next = [text, tokens].filter(Boolean).join('\n');
    setEditing(false);
    onEdit(next, draftTokens);
  };
  const sourceOptions = sourceReferences(message.sources ?? [], message.sessions);
  const inlineReferences = new Set(
    matchReferenceTokens(message.content, sourceOptions).map((token) => token.ref.key),
  );
  const looseSources = (message.sources ?? []).filter(
    (source) => !inlineReferences.has(source.key),
  );
  const looseSessions = (message.sessions ?? []).filter(
    (session) => !inlineReferences.has(session.id),
  );
  const images = message.images?.length ? (
    <MessageChips>
      {message.images.map((image) => (
        <MessageImage id={image.id} key={image.id} name={image.name} />
      ))}
    </MessageChips>
  ) : null;
  if (editing) {
    return (
      <UserMessageEditor
        editor={
          <div className="w-full max-w-message rounded-card border border-line-strong bg-surface px-3.5 py-2 text-ui-body shadow-card">
            <ComposerEditor
              autoFocus
              value={text}
              tokens={draftTokens}
              onChange={(value, tokens) => {
                setText(value);
                setDraftTokens(tokens);
              }}
              onSend={confirmEdit}
              onCaret={() => {}}
              onFiles={() => {}}
              menu={{
                onKey: (key) => {
                  if (key !== 'close') return false;
                  setEditing(false);
                  return true;
                },
              }}
              placeholderText={i18nT('chat.edit_message')}
              handleRef={editRef}
              referenceOptions={sourceOptions}
            />
          </div>
        }
        onCancel={() => setEditing(false)}
        onSubmit={confirmEdit}
        submitDisabled={!text.trim() && !message.images?.length}
      >
        {images}
      </UserMessageEditor>
    );
  }
  return (
    <UserMessageFrame>
      {message.comments?.length ? <MessageComments comments={message.comments} /> : null}
      {message.content ? (
        <UserBubble>
          <ChatMarkdown
            plainText={plainText}
            tokens={message.tokens}
            className="[&_code]:bg-transparent [&_code]:px-0 [&_pre]:bg-transparent [&_[data-streamdown=code-block]]:bg-transparent [&_[data-streamdown=code-block-header]]:bg-transparent"
            mode="static"
            references={
              inlineReferences.size
                ? { options: sourceOptions, onOpen: onOpenSource, onOpenSession }
                : undefined
            }
          >
            {message.content}
          </ChatMarkdown>
        </UserBubble>
      ) : null}
      {images}
      {message.attachments?.length ? (
        <MessageChips>
          {message.attachments.map((attachment, index) => (
            <MessageChip
              icon={<FileText className="size-4 shrink-0 text-ink-2" />}
              key={`${attachment.name}:${index}`}
              title={attachment.name}
            >
              {attachment.name}
            </MessageChip>
          ))}
        </MessageChips>
      ) : null}
      {looseSources.length || looseSessions.length ? (
        <MessageChips>
          {looseSources.map((source) => (
            <ChatReferenceToken
              activate={onOpenSource && (() => onOpenSource(source.key))}
              key={source.key}
              kind={source.key.endsWith('/') ? 'folder' : 'file'}
              path={source.title}
              title={source.title}
            />
          ))}
          {looseSessions.map((session) => (
            <ChatReferenceToken
              activate={onOpenSession && (() => onOpenSession(session.id))}
              key={session.id}
              kind="session"
              path={session.title}
            />
          ))}
        </MessageChips>
      ) : null}
      <MessageActions>
        {message.content ? (
          <CopyAction
            label={i18nT('chat.copy_message')}
            text={chatInputLabel(message.content, message.tokens)}
          />
        ) : null}
        {editable && (
          <IconButton
            aria-label={i18nT('chat.edit_message')}
            onClick={() => {
              setText(message.content);
              setDraftTokens(message.tokens ?? []);
              setEditing(true);
            }}
            title={i18nT('chat.edit_and_resend')}
          >
            <Pencil />
          </IconButton>
        )}
      </MessageActions>
    </UserMessageFrame>
  );
}

const clockOptions: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const dateOptions: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' };
const fullDateOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
};

function ReplyTime({ at }: { at: number }) {
  const now = new Date(useNow(60_000));
  const date = new Date(at);
  const clock = intlDateTimeFormat(clockOptions).format(date);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const dayOptions = date.getFullYear() === now.getFullYear() ? dateOptions : fullDateOptions;
  const label =
    at >= today
      ? i18nT('chat.today', { value0: clock })
      : at >= yesterday
        ? i18nT('chat.yesterday', { value0: clock })
        : `${intlDateTimeFormat(dayOptions).format(date)} ${clock}`;
  return <DropdownMenuLabel className="tabular-nums">{label}</DropdownMenuLabel>;
}

const INTERRUPT_PREFIX = 'chat.this_execution_is_interrupted';
type ReplyParts = ChatParts;
type ReplyTraceData = { parts: ReplyParts; durationMs: number };

function replyDuration({ startedAt, finishedAt }: WorkspaceChat['messages'][number]): number {
  return startedAt !== undefined && finishedAt !== undefined
    ? Math.max(0, finishedAt - startedAt)
    : 0;
}

function splitInterrupt(parts: ReplyParts) {
  const last = parts.at(-1);
  if (last?.type === 'text') {
    const prefix = [i18nT(INTERRUPT_PREFIX), translate('zh-CN', INTERRUPT_PREFIX)].find((text) =>
      last.text.startsWith(text),
    );
    if (prefix) return { parts: parts.slice(0, -1), reason: last.text.slice(prefix.length) };
  }
  return { parts, reason: null };
}

type ThreadMessage = CompactionHistoryMessage & { localCommand?: true };

const historyPageSize = 32;

function mergeCommands(
  transcript: ThreadMessage[],
  commands: (ThreadMessage & { startedAt: number })[],
) {
  if (!commands.length) return { messages: transcript, remaining: commands };
  const messages: ThreadMessage[] = [];
  let cursor = 0;
  for (const message of transcript) {
    while (cursor < commands.length && commands[cursor]!.startedAt < (message.startedAt ?? 0)) {
      messages.push(commands[cursor++]!);
    }
    messages.push(message);
  }
  return { messages, remaining: commands.slice(cursor) };
}

function threadWindow(
  history: ThreadMessage[],
  current: ThreadMessage[],
  requested: number | null,
  streaming: boolean,
) {
  const length = history.length + current.length;
  let start = Math.max(0, Math.min(requested ?? length, length - historyPageSize));
  const at = (index: number) =>
    index < history.length ? history[index] : current[index - history.length];
  while (start > 0) {
    const message = at(start)!;
    const previous = at(start - 1)!;
    if (
      (message.turnId && message.turnId === previous.turnId) ||
      (message.role === 'assistant' && previous.role === 'user') ||
      message.task ||
      previous.task
    ) {
      start--;
    } else break;
  }
  const messages =
    start < history.length
      ? history.slice(start).concat(current)
      : current.slice(start - history.length);
  let lastInput = length - 1;
  while (lastInput >= 0 && at(lastInput)!.role !== 'user') lastInput--;
  let replyStartedAt = at(lastInput + 1)?.startedAt;
  const lastMessage = messages.at(-1);
  if (streaming && lastMessage?.role === 'user' && !lastMessage.localCommand) {
    replyStartedAt = lastMessage.startedAt;
    messages.push({
      role: 'assistant',
      content: '',
      parts: [],
      startedAt: lastMessage.startedAt,
      turnId: lastMessage.turnId,
    });
  }
  return { messages, start, lastInput, replyStartedAt };
}

function traceParts(message: ThreadMessage): ReplyParts {
  return message.task
    ? [{ type: 'task', task: message.task, text: message.content }]
    : (message.parts ?? []);
}

function foldContinuedReplies(
  messages: ThreadMessage[],
  turnEnds: ReadonlyMap<string, number>,
  streaming: boolean,
) {
  const folded = new Map<number, ReplyTraceData | null>();
  const taskBubbles = new Set<number>();
  const pending: (ReplyTraceData & { index: number })[] = [];
  let completedReply: ThreadMessage | undefined;
  let carriedAcrossCompaction = false;
  messages.forEach((message, index) => {
    if (message.localCommand) {
      pending.length = 0;
      carriedAcrossCompaction = false;
    }
    if (message.compacted) carriedAcrossCompaction = pending.length > 0;
    if (message.role === 'user' && !message.localCommand) completedReply = undefined;
    if (
      message.role !== 'assistant' ||
      message.extension ||
      message.compacted ||
      message.localCommand
    )
      return;

    if (
      message.task &&
      completedReply &&
      (message.task.turnId === undefined || message.task.turnId !== completedReply.turnId)
    ) {
      taskBubbles.add(index);
      pending.length = 0;
      carriedAcrossCompaction = false;
      if (message.task.turnId !== undefined) completedReply = undefined;
      return;
    }

    const { parts } = splitInterrupt(traceParts(message));
    if (streaming && index === messages.length - 1) {
      if (carriedAcrossCompaction && pending.length) {
        for (const trace of pending) folded.set(trace.index, null);
        folded.set(index, {
          parts: [...pending.flatMap((trace) => trace.parts), ...parts],
          durationMs: pending.reduce(
            (total, trace) => total + trace.durationMs,
            message.task ? 0 : replyDuration(message),
          ),
        });
        pending.length = 0;
        carriedAcrossCompaction = false;
      }
      return;
    }

    const last = parts.findLast((part) =>
      part.type === 'tools' ? part.results.length > 0 : Boolean(part.text.trim()),
    );
    const continued = message.turnId !== undefined && turnEnds.get(message.turnId) !== index;
    const complete = !continued && isFinalReply(message);
    completedReply = complete ? message : undefined;
    if (last?.type === 'text' && complete) {
      if (pending.length) {
        for (const trace of pending) folded.set(trace.index, null);
        folded.set(index, {
          parts: [...pending.flatMap((trace) => trace.parts), ...parts],
          durationMs: pending.reduce(
            (total, trace) => total + trace.durationMs,
            replyDuration(message),
          ),
        });
      }
      pending.length = 0;
      carriedAcrossCompaction = false;
    } else if (last && parts.some((part) => part.type !== 'text'))
      pending.push({ index, parts, durationMs: message.task ? 0 : replyDuration(message) });
    else if (!last && complete && message.content.trim()) {
      pending.length = 0;
      carriedAcrossCompaction = false;
    }
  });
  return { folded, taskBubbles };
}

function AssistantMessage({
  message,
  foldedTrace,
  live,
  lastReply,
  followedByTaskNotice,
  turnEnd,
  activeTool,
  sessionId,
  onSaveNote,
  onFork,
  onRetry,
  onOpenFile,
  fileMenu,
}: {
  message: ThreadMessage;
  foldedTrace: ReplyTraceData | null | undefined;
  live: boolean;
  lastReply: boolean;
  followedByTaskNotice: boolean;
  turnEnd: boolean;
  activeTool: string | undefined;
  sessionId: string | null;
  onSaveNote: ((text: string) => void) | undefined;
  onFork: ((entryId: string) => void) | undefined;
  onRetry: (() => void) | undefined;
  onOpenFile: ((path: string) => void) | undefined;
  fileMenu: { sessionId: string; remote: boolean } | undefined;
}) {
  const expandChanges = useChatDisplay((state) => lastReply && state.changesCard === 'detailed');
  const { SiteCard, siteLinks } = useChatTabSource();
  if (message.localCommand) {
    return (
      <AssistantMessageFrame>
        <div data-assistant-bubble className="contents">
          <p className="whitespace-pre-wrap text-ui-chat-body leading-6.5 text-ink">
            {message.content}
          </p>
        </div>
      </AssistantMessageFrame>
    );
  }
  const split = splitInterrupt(traceParts(message));
  const parts = foldedTrace?.parts ?? split.parts;
  const reason = message.interrupted ? (split.reason ?? i18nT('chat.unknown_error')) : null;
  const moved = foldedTrace === null;
  const content = moved
    ? ''
    : reason
      ? split.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n\n')
      : message.content;
  const toolResults = moved
    ? undefined
    : foldedTrace
      ? parts.flatMap((part) => (part.type === 'tools' ? part.results : []))
      : message.toolResults;
  const complete = !live && !moved && (turnEnd || !message.turnId) && isFinalReply(message);
  const showChanges = complete && sessionId && message.turnId;
  const forkEntryId = content && onFork ? message.entryId : undefined;
  const repliedAt = message.finishedAt ?? message.startedAt;
  const lastPart = parts.findLast((part) =>
    part.type === 'tools' ? part.results.length > 0 : Boolean(part.text.trim()),
  );
  const endsWithTrace =
    lastPart !== undefined &&
    lastPart.type !== 'text' &&
    !reason &&
    !message.stopped &&
    !showChanges;
  if (moved && !reason && !message.stopped && !showChanges) return null;

  const renderText = (text: string, streaming: boolean, last: boolean) => {
    const markdown = (source: string, offset: number) => (
      <ChatMarkdown
        key={offset}
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming && !activeTool}
        animated={false}
        references={onOpenFile && { onOpen: onOpenFile, fileMenu }}
        replyImages
      >
        {source}
      </ChatMarkdown>
    );

    if (!last || !SiteCard) return markdown(text, 0);
    const cards = siteCardPlacements(text, toolResults ?? [], streaming, siteLinks);
    if (!cards.length) return text ? markdown(text, 0) : null;
    const nodes = [];
    let start = 0;
    for (const { siteId, entry, from, to, duplicate } of cards) {
      if (from > start) nodes.push(markdown(text.slice(start, from), start));
      if (!duplicate)
        nodes.push(
          <SiteCard
            key={siteId}
            siteId={siteId}
            onPreview={onOpenFile && (() => onOpenFile(entry))}
          >
            {to > from && markdown(text.slice(from, to), from)}
          </SiteCard>,
        );
      start = to;
    }
    if (start < text.length) nodes.push(markdown(text.slice(start), start));
    return nodes;
  };

  return (
    <AssistantMessageFrame
      className={endsWithTrace || followedByTaskNotice ? 'mb-0' : undefined}
      data-reply-live={live || undefined}
    >
      {!moved && (
        <div data-assistant-bubble className="contents">
          <ReplyTrace
            key={foldedTrace ? 'continued' : live ? 'live' : message.startedAt}
            live={live}
            complete={complete}
            parts={parts}
            startedAt={message.startedAt}
            durationMs={foldedTrace?.durationMs ?? replyDuration(message)}
            renderText={renderText}
          />
          {SiteCard && !live && lastPart?.type !== 'text' && toolResults?.length
            ? renderText('', false, true)
            : null}
          {complete && (content || Boolean(toolResults?.length)) && (
            <MessageActions className="mt-1 opacity-100">
              {toolResults?.length ? <ReplySources steps={toolResults} /> : null}
              {content && <CopyAction label={i18nT('chat.copy_answer')} text={content} />}
              {content && onSaveNote && (
                <IconButton
                  aria-label={i18nT('chat.save_as_note')}
                  onClick={() => onSaveNote(content)}
                  title={i18nT('chat.save_as_note')}
                >
                  <NotebookPen />
                </IconButton>
              )}
              {(onRetry || forkEntryId) && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label={i18nT('chat.more_actions')}
                      title={i18nT('chat.more_actions')}
                    >
                      <Ellipsis />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {repliedAt !== undefined && <ReplyTime at={repliedAt} />}
                    {onRetry && (
                      <DropdownMenuItem onSelect={onRetry}>
                        <ArrowPath />
                        {i18nT('chat.retry')}
                      </DropdownMenuItem>
                    )}
                    {forkEntryId && (
                      <DropdownMenuItem onSelect={() => onFork!(forkEntryId)}>
                        <BranchIcon />
                        {i18nT('chat.create_conversation_branch')}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </MessageActions>
          )}
        </div>
      )}
      {reason && <ErrorCard onRetry={onRetry} reason={reason} />}
      {message.stopped && !live && (
        <p className="my-2 text-ui-body text-ink-2">{i18nT('chat.stopped')}</p>
      )}
      {showChanges && (
        <TurnChangesCard
          key={expandChanges ? 'open' : 'closed'}
          defaultOpen={expandChanges}
          sessionId={sessionId}
          turnId={showChanges}
        />
      )}
    </AssistantMessageFrame>
  );
}

const AssistantRow = memo(AssistantMessage);
const UserRow = memo(UserMessage);

function RetryDivider({ attempt, maxAttempts }: { attempt: number; maxAttempts: number }) {
  return (
    <div className="my-6 flex items-center gap-3 text-ui-body text-ink-2" role="status">
      <span className="h-px flex-1 bg-line" />
      <Shimmer>
        {i18nT('chat.connection_interrupted_retrying')}
        {attempt}/{maxAttempts}）
      </Shimmer>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function ChatThread({
  chat,
  onOpenSource,
  onOpenSession,
  onSaveNote,
  onEditLast,
  onFork,
  onSidechat,
  onAskImage,
  draftKey,
  fileSessionId: fileSession,
  compactionHistory,
  messagesAfterCompaction,
  commandReplies,
}: {
  chat: WorkspaceChat;
  commandReplies?: LocalCommandReply[];
  compactionHistory?: CompactionHistoryMessage[];
  messagesAfterCompaction?: WorkspaceChat['messages'];
  onAskImage?: (text: string, context: string[]) => Promise<void>;
  onSidechat?: (quote: string) => void;
  draftKey?: string | null;
  fileSessionId?: string | null;
  onOpenSource?: (key: string) => void;
  onOpenSession?: (id: string) => void;
  onSaveNote?: (text: string) => void;
  onEditLast?: (text: string, comments?: ChatComment[], tokens?: ChatTokenPosition[]) => void;
  onFork?: (entryId: string) => void;
}) {
  const replyDraftKey = draftKey === undefined ? chat.sessionId : draftKey;
  const fileSessionId = fileSession === undefined ? chat.sessionId : fileSession;
  const { openReplyFile } = useChatTabSource();
  const remoteProject = useWorkspaceStore((state) =>
    state.workspace.entries.some((entry) => entry.id === chat.projectId && entry.remoteId),
  );
  const openFile =
    onOpenSource &&
    ((path: string) => {
      const key = fileLinkKey(path, chat.cwd, remoteProject ? chat.projectId : null);
      if (openReplyFile && fileSessionId) openReplyFile(key, fileSessionId, chat.projectId);
      else onOpenSource(key);
    });
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [historyStart, setHistoryStart] = useState<number | null>(null);
  const [scroll] = useState(() => {
    let followBottom = false;
    let lineHeight = 0;
    let lastTop = 0;
    let anchor: string | null = null;
    const update = (element: HTMLDivElement) => {
      if (!lineHeight) {
        const style = getComputedStyle(element);
        lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize);
      }
      const atBottomNow =
        element.scrollHeight - element.scrollTop - element.clientHeight <= lineHeight;
      setAtBottom(atBottomNow);
      if (atBottomNow) followBottom = true;
      else if (element.scrollTop < lastTop) followBottom = false;
      lastTop = element.scrollTop;
      return atBottomNow;
    };
    return {
      update,
      setFollowing: (next: boolean) => {
        followBottom = next;
      },
      anchorTo: (key: string, element: HTMLDivElement, streaming: boolean) => {
        if (anchor === key) return;
        anchor = key;
        followBottom = streaming;
        element.scrollTo({ top: element.scrollHeight, behavior: 'instant' });
      },
      resize: (element: HTMLDivElement) => {
        lineHeight = 0;
        if (followBottom) element.scrollTop = element.scrollHeight;
        update(element);
      },
    };
  });

  const transcript = compactionHistory
    ? (messagesAfterCompaction ?? [])
    : chat.messages[0]?.compacted
      ? chat.messages.slice(1)
      : chat.messages;
  const local = (commandReplies ?? [])
    .flatMap(
      ({ input, reply, sentAt, repliedAt }) =>
        [
          { role: 'user', content: input, startedAt: sentAt, localCommand: true },
          {
            role: 'assistant',
            content: reply,
            startedAt: repliedAt,
            localCommand: true,
          },
        ] satisfies ThreadMessage[],
    )
    .sort((a, b) => a.startedAt - b.startedAt);
  const history = mergeCommands(compactionHistory ?? [], local);
  const current = mergeCommands(transcript, history.remaining);
  const streaming = Boolean(chat.running);
  const { messages, start, lastInput, replyStartedAt } = threadWindow(
    history.messages,
    current.remaining.length ? current.messages.concat(current.remaining) : current.messages,
    historyStart,
    streaming && !chat.compacting,
  );
  const historyLength = messages.findLastIndex((message) => message.compacted) + 1;

  const lastUser = transcript.findLast((message) => message.role === 'user');

  const turnEnds = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.turnId) turnEnds.set(message.turnId, index);
  });
  const { folded: foldedTraces, taskBubbles } = foldContinuedReplies(messages, turnEnds, streaming);
  const lastReplyIndex = messages.findLastIndex(
    (message) =>
      message.role === 'assistant' &&
      !message.task &&
      !message.extension &&
      !message.compacted &&
      !message.localCommand,
  );

  const anchorKey = `${chat.sessionId}:${lastInput}:${replyStartedAt ?? ''}`;
  const observeScroll = (content: HTMLDivElement | null) => {
    if (!content) return;
    const viewport = content.parentElement as HTMLDivElement;
    scroll.anchorTo(anchorKey, viewport, streaming);
    const resize = () => scroll.resize(viewport);
    resize();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(content);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  };

  const handleEditLast = (text: string, tokens?: ChatTokenPosition[]) =>
    onEditLast?.(text, undefined, tokens);
  const retry =
    onEditLast && lastUser && !lastUser.scheduled
      ? () => {
          const tokens = (lastUser.images ?? []).map((image) =>
            chatImageToken(image.id, image.name),
          );
          const text = [lastUser.content, ...tokens].filter(Boolean).join('\n');
          if (lastUser.tokens?.length) onEditLast(text, lastUser.comments, lastUser.tokens);
          else onEditLast(text, lastUser.comments);
        }
      : undefined;
  const fileMenu = fileSessionId ? { sessionId: fileSessionId, remote: remoteProject } : undefined;

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        className="size-full overflow-y-auto [overflow-anchor:none]"
        aria-label={i18nT('chat.conversation_message')}
        onScroll={(event) => {
          if (scroll.update(event.currentTarget) && historyStart !== null) setHistoryStart(null);
        }}
        onClickCapture={(event) => {
          if ((event.target as HTMLElement).closest('[data-trace-toggle]'))
            scroll.setFollowing(false);
        }}
      >
        <ReplyImageContext.Provider
          value={
            chat.sessionId ? { sessionId: chat.sessionId, cwd: chat.cwd, ask: onAskImage } : null
          }
        >
          <div
            ref={observeScroll}
            className="relative mx-auto w-full max-w-reading px-app py-app-gap"
          >
            {start > 0 && (
              <div className="mb-5 flex justify-center">
                <Button
                  variant="ghost"
                  onClick={() => {
                    const viewport = scrollRef.current!;
                    const distance = viewport.scrollHeight - viewport.scrollTop;
                    scroll.setFollowing(false);
                    flushSync(() => setHistoryStart(Math.max(0, start - historyPageSize)));
                    viewport.scrollTop = viewport.scrollHeight - distance;
                  }}
                >
                  <ChevronUpIcon aria-hidden />
                  {i18nT('chat.view_older_news')}
                </Button>
              </div>
            )}
            {messages.map((message, index) =>
              message.compacted ? (
                <CompactionDivider
                  key={message.entryId ?? `${chat.sessionId}:${start + index}`}
                  mode={message.compaction?.mode}
                  releasedTokens={message.compaction?.releasedTokens}
                >
                  {message.entryId && message.content && (
                    <div
                      data-assistant-body
                      className="min-w-0 text-ui-chat-body leading-6.5 text-ink [&_p+p]:mt-5"
                    >
                      <ChatMarkdown mode="static">{message.content}</ChatMarkdown>
                    </div>
                  )}
                </CompactionDivider>
              ) : message.extension ? (
                <ExtensionMessage
                  customType={message.extension.customType}
                  key={`${chat.sessionId}:${start + index}`}
                >
                  <ChatMarkdown className="text-ui-body" mode="static">
                    {message.content}
                  </ChatMarkdown>
                </ExtensionMessage>
              ) : message.role === 'user' ? (
                <UserRow
                  key={`${chat.sessionId}:${start + index}`}
                  message={message}
                  onOpenSource={onOpenSource}
                  onOpenSession={onOpenSession}
                  onEdit={handleEditLast}
                  editable={
                    index >= historyLength &&
                    message === lastUser &&
                    !streaming &&
                    onEditLast !== undefined
                  }
                />
              ) : message.task && taskBubbles.has(index) ? (
                <Card
                  aria-label={i18nT('chat.background_task_receipt')}
                  className="my-3 w-full bg-field px-3 py-0 shadow-hairline"
                  key={`${chat.sessionId}:${start + index}`}
                  role="group"
                  variant="inset"
                >
                  <TaskNoticeStep standalone task={message.task} text={message.content} />
                </Card>
              ) : (
                <AssistantRow
                  followedByTaskNotice={Boolean(messages[index + 1]?.task)}
                  key={`${chat.sessionId}:${start + index}`}
                  sessionId={chat.sessionId}
                  onRetry={
                    index === messages.length - 1 && !streaming && !message.localCommand
                      ? retry
                      : undefined
                  }
                  live={streaming && index === messages.length - 1 && !message.localCommand}
                  lastReply={index === lastReplyIndex}
                  turnEnd={message.turnId !== undefined && turnEnds.get(message.turnId) === index}
                  message={message}
                  foldedTrace={foldedTraces.get(index)}
                  activeTool={
                    streaming && index === messages.length - 1 && !message.localCommand
                      ? chat.activeTool
                      : undefined
                  }
                  onSaveNote={onSaveNote}
                  onFork={streaming || index < historyLength ? undefined : onFork}
                  onOpenFile={openFile}
                  fileMenu={fileMenu}
                />
              ),
            )}
            {chat.queued?.map((text, index) => (
              <UserRow
                key={`${chat.sessionId}:insert:${index}`}
                message={{
                  role: 'user',
                  content: stripChatImageTokens(text) || i18nT('chat.picture_or_attachment'),
                }}
                onOpenSource={onOpenSource}
                onOpenSession={onOpenSession}
                onEdit={handleEditLast}
                editable={false}
              />
            ))}
            {chat.compacting && <CompactionDivider pending />}
            {chat.retry && (
              <RetryDivider attempt={chat.retry.attempt} maxAttempts={chat.retry.maxAttempts} />
            )}
          </div>
        </ReplyImageContext.Provider>
      </div>
      {!atBottom && messages.length > 0 && (
        <button
          aria-label={i18nT('chat.back_to_bottom')}
          className="absolute bottom-3 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-line bg-surface text-ink-2 shadow-raised transition-colors hover:bg-hover-strong hover:text-ink"
          onClick={() => {
            scroll.setFollowing(true);
            const el = scrollRef.current;
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            el?.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
          }}
          type="button"
        >
          <ArrowDown className="size-4" />
        </button>
      )}
      {replyDraftKey && (
        <ReplyCommentLayer draftKey={replyDraftKey} onSidechat={onSidechat} scrollRef={scrollRef} />
      )}
    </div>
  );
}
