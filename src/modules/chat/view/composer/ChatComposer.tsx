import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathIcon,
  ArrowsPointingInIcon,
  CalendarDaysIcon,
  ChatBubbleLeftEllipsisIcon,
  CommandLineIcon,
  ChatBubbleLeftIcon as MessageSquare,
  ClipboardDocumentListIcon,
  DocumentTextIcon as FileText,
  EnvelopeIcon,
  FolderOpenIcon,
  GlobeAltIcon as Globe,
  LinkIcon,
  ListBulletIcon,
  PencilSquareIcon,
  PhotoIcon,
  ShieldCheckIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import { PlayIcon } from '@heroicons/react/24/solid';
import {
  useConnectorAccounts,
  useConnectorCatalog,
  type ConnectorApp,
} from '../../../connectors/view';
import { cn } from '../../../../ui/cn';
import { Button } from '../../../../ui/Button';
import { FileIcon } from '../../../../ui/FileIcon';
import { formatBytes } from '../../../../ui/format-bytes';
import type { ComposerContext } from './composer-context';
import { ChatComposerMenu } from './ChatComposerMenu';
import { ChatModelPicker } from './ChatModelPicker';
import { ChatPermissionPicker } from './ChatPermissionPicker';
import { CommentCard } from '../../../../ui/agent/Comment';
import {
  ComposerCard,
  ComposerCardBody,
  composerCardFrame,
  composerCardLayout,
  composerCardText,
} from '../../../../ui/agent/ComposerCard';
import { FileThumbnail } from '../../../document/view';
import { formatDuration } from '../thread/ToolTimeline';
import { openSubagent } from '../thread/ToolViews';
import { BackgroundTasks } from '../../../../ui/agent/BackgroundTasks';
import { ContextIndicator } from '../../../../ui/agent/ContextIndicator';
import {
  PromptInput,
  PromptInputAttachments,
  PromptInputMenu,
  PromptInputMenuItem,
  PromptInputMenuSeparator,
  PromptInputNotice,
  PromptInputSubmit,
  PromptInputToolbar,
} from '../../../../ui/agent/PromptInput';
import { QueuedMessages } from '../../../../ui/agent/QueuedMessages';
import { useChatTabSource } from '../ChatSource';
import type {
  BackgroundTaskView,
  ChatMediaView,
  ContextUsageView,
  PermissionMode,
} from '../../../../core/protocol/agent';
import type { LlmProviderView } from '../../../../core/protocol/llm';
import { SESSION_COMMANDS, type SessionCommandName } from '../../../../core/protocol/agent';
import {
  CHAT_ATTACHMENT_MAX,
  chatFileKindOfFile,
  chatImageToken,
  INLINE_IMAGE_MAX,
  matchChatImageTokens,
  parseChatBlocks,
  stripChatImageTokens,
} from '../../../../core/protocol/chat-input';
import type { ChatReference } from '../tab/use-chat';
import type { ChatDraftComment } from './drafts';
import { ComposerEditor, type ComposerEditorHandle } from './ComposerEditor';
import { ImageViewer } from '../reply/ReplyImageViewer';
import { chatMediaUrl } from '../reply/reply-images';
import type { ChatToken, ChatTokenPosition } from '../../../../core/protocol/chat-input';
import { commandArgumentHint, formatCommandArgument } from './command-arguments';
import {
  fetchChatMediaPreview,
  getChatMediaPreview,
  releaseChatMedia,
  setChatMediaPreview,
} from '../reply/media';
import { agentClient, capabilitiesClient, chatClient, onWebSearchChanged } from '../client';
import { useAttachmentStaging } from './use-chat-attachments';
import { Skeleton } from '../../../../ui/Skeleton';
import { errorMessage } from '../../../../core/protocol/contract';

const todoPrompt = '帮我查看还未完成的个人待办';

const builtinCommands = [
  { name: '待办', prompt: todoPrompt, hint: '查询个人待办', icon: ListBulletIcon },
  { name: '邮件', prompt: '帮我查找最近的未读邮件', hint: '通过邮箱连接器', icon: EnvelopeIcon },
  {
    name: '资料',
    prompt: '帮我在项目中查找相关文件',
    hint: '搜索并读取资料',
    icon: FolderOpenIcon,
  },
  {
    name: '整理',
    prompt: '帮我把引用资料里的要点整理成一份笔记',
    hint: '生成并保存笔记',
    icon: PencilSquareIcon,
  },
];

const sessionCommandIcons: Record<SessionCommandName, typeof CommandLineIcon> = {
  plan: ClipboardDocumentListIcon,
  permission: ShieldCheckIcon,
  compact: ArrowsPointingInIcon,
  autocompact: ArrowsPointingInIcon,
  reload: ArrowPathIcon,
  name: TagIcon,
  btw: ChatBubbleLeftEllipsisIcon,
};

const connectorActions = [
  {
    slug: 'gmail',
    icon: EnvelopeIcon,
    label: '查看 Gmail 未读邮件',
    prompt: '帮我查看 Gmail 最近的未读邮件，并列出需要处理的事项。',
  },
  {
    slug: 'outlook',
    icon: EnvelopeIcon,
    label: '查看 Outlook 未读邮件',
    prompt: '帮我查看 Outlook 最近的未读邮件，并列出需要处理的事项。',
  },
  {
    slug: 'googlecalendar',
    icon: CalendarDaysIcon,
    label: '查看今日日程',
    prompt: '帮我查看 Google Calendar 中今天的日程，按时间排列。',
  },
  {
    slug: 'googledrive',
    icon: FolderOpenIcon,
    label: '查找 Google Drive 文件',
    prompt: '请在 Google Drive 中查找这些文件：',
  },
  {
    slug: 'slack',
    icon: MessageSquare,
    label: '搜索 Slack 消息',
    prompt: '请在 Slack 中搜索这个话题：',
  },
  {
    slug: 'notion',
    icon: FileText,
    label: '查找 Notion 页面',
    prompt: '请在 Notion 中查找这些页面：',
  },
  {
    slug: 'github',
    icon: FolderOpenIcon,
    label: '查询 GitHub 仓库',
    prompt: '请查看这个 GitHub 仓库的最新动态：',
  },
];

type MenuState = { kind: 'slash' | 'mention' | 'session'; query: string; start: number } | null;

function detectMenu(text: string, caret: number): MenuState {
  const before = text.slice(0, caret);
  const slash = /(?:^|\s)\/([^\s]{0,30})$/.exec(before);
  if (slash) return { kind: 'slash', query: slash[1]!, start: caret - slash[1]!.length - 1 };
  const mention = /(?:^|\s)@([^\s@]{0,50})$/.exec(before);
  if (mention)
    return { kind: 'mention', query: mention[1]!, start: caret - mention[1]!.length - 1 };
  const session = /(?:^|\s)#([^\s#]{0,50})$/.exec(before);
  if (session)
    return { kind: 'session', query: session[1]!, start: caret - session[1]!.length - 1 };
  return null;
}

export function cacheHitRateText(usage: ContextUsageView): string {
  const { inputTokens, cachedTokens } = usage;
  if (inputTokens === undefined || cachedTokens === undefined) return '—';
  const total = inputTokens + cachedTokens;
  return total > 0 ? `${((cachedTokens / total) * 100).toFixed(1)}%` : '—';
}

const webSearchOptionsKey = ['capabilities', 'webSearchOptions'];

function ComposerImage({
  id,
  name,
  onOpen,
  onRemove,
}: {
  id: string;
  name: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const { data: url } = useQuery({
    queryKey: ['chat', 'media', id],
    queryFn: () => fetchChatMediaPreview(id),
    initialData: getChatMediaPreview(id),
    staleTime: Infinity,
  });
  return (
    <ComposerCard onRemove={onRemove} removeLabel={`移除图片 ${name}`}>
      {url ? (
        <button
          aria-label={`放大查看 ${name}`}
          className={cn(composerCardFrame, 'cursor-zoom-in')}
          onClick={onOpen}
          type="button"
        >
          <img alt={name} className="size-full object-cover" draggable={false} src={url} />
        </button>
      ) : (
        <div
          className={cn(composerCardFrame, 'grid place-items-center text-ink-2')}
          role="img"
          aria-label={name}
        >
          <PhotoIcon className="size-6" />
        </div>
      )}
    </ComposerCard>
  );
}

export function ChatComposer({
  value: draft,
  tokens,
  onChange,
  onSend,
  onStop,
  busy,
  configured,
  providerId = null,
  model,
  modelUnavailable = false,
  onModelSelect,
  effort,
  effortLevels,
  onEffortSelect,
  referenceOptions,
  attachments,
  comments,
  onCommentsChange,
  onAddAttachmentView,
  onRemoveAttachment,
  contextUsage = null,
  notice = null,
  onDismissNotice,
  hero = false,
  context = null,
  projectId = null,
  onSelectProject,
  projectSwitching = false,
  hideAgentActions = false,
  embedded = false,
  sidechat = false,
  queued = [],
  onWithdrawQueued,
  tasks = [],
  onStopTask,
  permissionMode = null,
  onPermissionMode,
  sessionId = null,
}: {
  queued?: string[];
  onWithdrawQueued?: () => void;
  tasks?: BackgroundTaskView[];
  onStopTask?: (taskId: string) => void;
  permissionMode?: PermissionMode | null;
  onPermissionMode?: (mode: PermissionMode) => void;
  sessionId?: string | null;
  sidechat?: boolean;
  context?: ComposerContext | null;
  projectId?: string | null;
  onSelectProject?: (projectId: string | null) => void;
  projectSwitching?: boolean;
  hideAgentActions?: boolean;
  embedded?: boolean;
  notice?: string | null;
  onDismissNotice?: () => void;
  value: string;
  tokens?: ChatTokenPosition[];
  onChange: (update: (current: string) => string, tokens?: ChatTokenPosition[]) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  configured: boolean;
  providerId?: string | null;
  model: string;
  modelUnavailable?: boolean;
  onModelSelect: (provider: LlmProviderView, model: string) => void;
  effort: string | null;
  effortLevels: string[];
  onEffortSelect: (level: string) => void;
  referenceOptions: ChatReference[];
  attachments: ChatMediaView[];
  comments: ChatDraftComment[];
  onCommentsChange: (comments: ChatDraftComment[]) => void;
  onAddAttachmentView: (view: ChatMediaView) => void;
  onRemoveAttachment: (id: string) => void;
  contextUsage?: ContextUsageView | null;
  hero?: boolean;
}) {
  const { navigate, LibraryPicker } = useChatTabSource();
  const editorRef = useRef<ComposerEditorHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const { loading, stage, cancel } = useAttachmentStaging();
  const [wrapped, setWrapped] = useState(false);
  const images = matchChatImageTokens(draft);
  const value = images.length
    ? parseChatBlocks(draft)
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
    : draft;
  const hasMedia =
    images.length > 0 || attachments.length > 0 || loading.length > 0 || comments.length > 0;
  const expanded = hasMedia || (value.length > 0 && (wrapped || value.includes('\n')));
  const permissionOnRight = !expanded && Boolean(permissionMode && onPermissionMode && !sidechat);
  const inlineHint = sidechat ? null : commandArgumentHint(value);
  const contextIndicator = configured && contextUsage && (
    <ContextIndicator cacheHitRate={cacheHitRateText(contextUsage)} usage={contextUsage} />
  );
  const [menu, setMenu] = useState<MenuState>(null);
  const [index, setIndex] = useState(0);
  const menuListId = `${useId()}-list`;
  const menuOptionId = (position: number) => `${menuListId}-option-${position}`;
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<{ id: string; name: string } | null>(null);
  const queryClient = useQueryClient();
  const customCommands = useQuery({
    queryKey: ['settings', 'commands'],
    queryFn: () => agentClient['list-commands']({}),
  }).data;
  const searchQuery = useQuery({
    queryKey: webSearchOptionsKey,
    queryFn: () => capabilitiesClient.listWebSearchOptions(),
    enabled: !sidechat && Boolean(window.delionBot),
  });
  const searchEntries = searchQuery.data?.entries ?? null;
  const searchSelectedId = searchQuery.data?.selectedId ?? null;
  const searchFailed = searchQuery.isError;
  const showAgentActions = hero && configured && !modelUnavailable && !hideAgentActions;
  const {
    status: connectorStatus,
    provider: connectorProvider,
    configured: connectorsConfigured,
    accounts,
  } = useConnectorAccounts();
  const [connectorOrder] = useState(() =>
    connectorActions
      .map((action) => ({ action, order: Math.random() }))
      .sort((left, right) => left.order - right.order)
      .map(({ action }) => action),
  );
  const connectedApps = new Set(
    (connectorsConfigured ? accounts.data : undefined)
      ?.filter(({ status }) => status === 'ACTIVE')
      .map(({ toolkit }) => toolkit.slug),
  );
  const connectorCatalog = useConnectorCatalog(connectorsConfigured && connectedApps.size > 0);
  const availableConnectors = connectorCatalog.data?.filter(({ slug }) => connectedApps.has(slug));
  const connectorsFailed = connectorStatus.isError || accounts.isError || connectorCatalog.isError;
  const connectorsLoading =
    connectorStatus.isFetching || accounts.isFetching || connectorCatalog.isFetching;
  const { data: capabilities } = useQuery({
    queryKey: ['capabilities', 'builtin'],
    queryFn: () => capabilitiesClient.listBuiltinCapabilities(),
    enabled: showAgentActions && Boolean(window.delionBot),
  });
  const { data: skills } = useQuery({
    queryKey: ['capabilities', 'skills'],
    queryFn: () => capabilitiesClient.listSkills(),
    enabled: showAgentActions && !context?.remote && Boolean(window.delionBot),
  });
  const agentActions = [
    ...connectorOrder.map((action) => ({ ...action, available: connectedApps.has(action.slug) })),
    {
      icon: ListBulletIcon,
      label: '查看待办',
      prompt: todoPrompt,
      available:
        !context?.remote &&
        skills?.some(
          ({ name, origin, enabled }) => name === 'todo' && origin === 'builtin' && enabled,
        ),
    },
    {
      icon: LinkIcon,
      label: '总结网页',
      prompt: '请阅读并总结这个网页：',
      available: capabilities?.some(({ name, enabled }) => name === 'web_fetch' && enabled),
    },
    {
      icon: Globe,
      label: '搜索网络',
      prompt: '请联网搜索：',
      available: searchSelectedId !== null,
    },
  ]
    .filter(({ available }) => available)
    .slice(0, 3);
  const refreshSearch = async () => {
    await queryClient.cancelQueries({ queryKey: webSearchOptionsKey });
    await queryClient.invalidateQueries({ queryKey: webSearchOptionsKey });
  };
  const mountPrompt = (prompt: HTMLDivElement | null) => {
    if (!prompt) return;
    const unsubscribe = onWebSearchChanged(() => void refreshSearch());
    const editor = prompt.querySelector<HTMLElement>('.cm-content');
    const toolbar = prompt?.querySelector<HTMLElement>('[data-slot="prompt-input-toolbar"]');
    const add = prompt?.querySelector<HTMLElement>('[data-slot="composer-add"]');
    if (!editor || !toolbar || !add) return unsubscribe;

    const lineContents = document.createRange();
    const measure = () => {
      const line = editor.querySelector<HTMLElement>('.cm-line');
      if (!line || !prompt.clientWidth) return;
      const permission = prompt.querySelector<HTMLElement>('[data-slot="composer-permission"]');
      const modelName = toolbar.querySelector<HTMLElement>('[data-slot="composer-model-name"]');
      const { paddingLeft, paddingRight, columnGap } = getComputedStyle(prompt);
      const inlineWidth =
        prompt.clientWidth -
        parseFloat(paddingLeft) -
        parseFloat(paddingRight) -
        add.offsetWidth -
        toolbar.offsetWidth +
        (modelName?.offsetWidth
          ? modelName.offsetWidth + parseFloat(getComputedStyle(modelName.parentElement!).columnGap)
          : 0) -
        (permission ? permission.offsetWidth + parseFloat(columnGap) : 0) -
        2 * parseFloat(columnGap);
      lineContents.selectNodeContents(line);
      setWrapped(
        line.getBoundingClientRect().height >
          Math.ceil(parseFloat(getComputedStyle(line).lineHeight)) ||
          lineContents.getBoundingClientRect().width > inlineWidth,
      );
    };
    const contentObserver = new MutationObserver(measure);
    contentObserver.observe(editor, { childList: true, subtree: true, characterData: true });
    const sizeObserver = new ResizeObserver(measure);
    for (const element of [prompt, editor, toolbar, add]) sizeObserver.observe(element);
    return () => {
      contentObserver.disconnect();
      sizeObserver.disconnect();
      unsubscribe();
    };
  };

  const slashItems: ((typeof builtinCommands)[number] & {
    session?: boolean;
    argumentHint?: string;
  })[] =
    menu?.kind === 'slash'
      ? [
          ...builtinCommands,
          ...(customCommands ?? []).map((command) => ({
            ...command,
            hint: '自定义',
            icon: CommandLineIcon,
          })),
          ...(sidechat ? [] : SESSION_COMMANDS).map((command) => ({
            name: command.name,
            prompt: `/${command.name} `,
            icon: sessionCommandIcons[command.name],
            argumentHint:
              'argument' in command ? formatCommandArgument(command.argument) : undefined,
            hint: command.description,
            session: true,
          })),
        ].filter((command) => command.name.includes(menu.query))
      : [];
  const mentionItems =
    menu && menu.kind !== 'slash'
      ? referenceOptions
          .filter(
            (option) =>
              Boolean(option.session) === (menu.kind === 'session') &&
              option.title.toLowerCase().includes(menu.query.toLowerCase()),
          )
          .slice(0, 8)
      : [];
  const items: (typeof slashItems)[number][] | ChatReference[] =
    menu?.kind === 'slash' ? slashItems : mentionItems;
  const menuOpen = menu !== null && items.length > 0;
  const firstSessionCommand = slashItems.findIndex((item) => 'session' in item);
  const separatorBefore = firstSessionCommand > 0 ? firstSessionCommand : undefined;

  const handleCaret = (text: string, caret: number) => {
    if (fileError) setFileError(null);
    const next = detectMenu(text, caret);
    const kindChanged = next?.kind !== menu?.kind;
    const queryChanged = next?.query !== menu?.query;
    if (kindChanged || queryChanged) setIndex(0);
    setMenu(next);
  };

  const handleSelect = (position: number) => {
    if (!menu) return;
    const caret = editorRef.current?.selectionStart() ?? value.length;
    if (menu.kind === 'slash') {
      const command = slashItems[position];
      if (!command) return;
      editorRef.current?.replaceRange(menu.start, caret, command.prompt);
    } else {
      const option = mentionItems[position];
      if (!option) return;
      editorRef.current?.replaceRange(
        menu.start,
        caret,
        `${option.session ? '#' : '@'}${option.title} `,
      );
    }
    setMenu(null);
    setIndex(0);
    editorRef.current?.focus();
  };

  const insertMention = () => {
    const caret = editorRef.current?.selectionStart() ?? value.length;
    const prefix = caret > 0 && !/\s/.test(value[caret - 1]!) ? ' ' : '';
    editorRef.current?.insertAt(caret, `${prefix}@`);
    editorRef.current?.focus();
  };

  const insertPromptToken = (token: ChatToken) => {
    const caret = editorRef.current?.selectionStart() ?? value.length;
    editorRef.current?.insertToken(caret, token);
    editorRef.current?.focus();
  };

  const insertConnector = (app: ConnectorApp) => {
    if (connectorProvider)
      insertPromptToken({ kind: 'connector', provider: connectorProvider, ...app });
  };

  const appendPrompt = (prompt: string) => {
    editorRef.current?.insertAt(value.length, `${value.trim() ? '\n\n' : ''}${prompt}`);
    editorRef.current?.focus();
  };

  const addImageView = (view: ChatMediaView) => {
    setChatMediaPreview(view.id, view.previewUrl);
    onChange((current) => current + chatImageToken(view.id, view.name));
  };

  const addFiles = async (files: File[]) => {
    if (!window.delionBot) return;
    let imageCount = images.length;
    let attachmentCount = attachments.length + loading.length;
    const attachedIds = attachments.map(({ id }) => id);
    const batchHashes = new Set<string>();
    for (const file of files) {
      const kind = await chatFileKindOfFile(file);
      if (kind === 'image' && imageCount >= INLINE_IMAGE_MAX) {
        setFileError(`最多添加 ${INLINE_IMAGE_MAX} 张图片`);
        continue;
      }
      if (kind !== 'image' && attachmentCount >= CHAT_ATTACHMENT_MAX) {
        setFileError(`附件最多 ${CHAT_ATTACHMENT_MAX} 个`);
        continue;
      }
      try {
        if (kind === 'image') {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const view = await agentClient['stage-media']({ name: file.name, bytes });
          addImageView(view);
          imageCount += 1;
        } else {
          const view = await stage(file, attachedIds, batchHashes);
          if (view) {
            try {
              onAddAttachmentView(view);
            } catch (error) {
              releaseChatMedia([view.id]);
              throw error;
            }
            attachmentCount += 1;
          }
        }
        setFileError(null);
      } catch (e) {
        setFileError(errorMessage(e));
      }
    }
  };

  const menuApi = {
    onKey: (key: 'down' | 'up' | 'select' | 'close'): boolean => {
      if (!menuOpen) return false;
      if (key === 'close') {
        setMenu(null);
        setIndex(0);
        return true;
      }
      if (key === 'down') {
        setIndex((current) => (current + 1) % items.length);
        return true;
      }
      if (key === 'up') {
        setIndex((current) => (current - 1 + items.length) % items.length);
        return true;
      }
      handleSelect(index);
      return true;
    },
  };

  const canSend =
    value.trim().length > 0 ||
    images.length > 0 ||
    attachments.length > 0 ||
    loading.length > 0 ||
    comments.length > 0;
  const send = () => {
    if (loading.length) setFileError('附件仍在添加，完成后再发送');
    else onSend();
  };

  const sendable = configured && !modelUnavailable && !projectSwitching && canSend;
  const stoppable = busy && (sidechat || !canSend);

  const selectSearchEntry = async (id: string | null) => {
    if (!window.delionBot) return;
    try {
      await capabilitiesClient.selectWebSearchEntry(id);
      void refreshSearch();
    } catch (cause) {
      setFileError(errorMessage(cause));
    }
  };

  const previewed =
    previewing && images.some(([, , id]) => id === previewing.id) ? previewing : null;
  const hasNotice = Boolean(fileError ?? notice);
  const extras = (
    <>
      {queued.length > 0 && (
        <QueuedMessages
          className={embedded ? 'mb-1' : undefined}
          messages={queued.map((text) => stripChatImageTokens(text) || '图片或附件')}
          onWithdraw={onWithdrawQueued}
        />
      )}
      {hasNotice && (
        <PromptInputNotice
          inline={embedded}
          message={(fileError ?? notice)!}
          onDismiss={fileError ? () => setFileError(null) : onDismissNotice}
        />
      )}
    </>
  );
  const composer = (
    <div className={cn('relative', previewed && 'mt-13 w-full max-w-138 shrink-0 text-ink')}>
      {embedded ? (
        <>
          {(queued.length > 0 || hasNotice) && <div className="pt-1">{extras}</div>}
          <div className="border-t border-line" />
        </>
      ) : (
        extras
      )}
      <input
        className="hidden"
        multiple
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          void addFiles(files);
        }}
        ref={fileInputRef}
        type="file"
      />
      {LibraryPicker && (
        <LibraryPicker
          onOpenChange={setLibraryOpen}
          onPick={(file) => void addFiles([file])}
          open={libraryOpen}
        />
      )}
      <PromptInput
        ref={mountPrompt}
        className={cn(
          'flex flex-wrap items-center gap-2',
          embedded
            ? 'px-floating-chat-inset py-1.5 touch:px-floating-chat-inset-touch touch:py-0'
            : 'px-2 py-2.5',
        )}
        dragging={dragging}
        dropHint="松开以添加图片或附件"
        material={embedded ? 'embedded' : 'glass'}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          setDragging(false);
          const files = [...(event.dataTransfer?.files ?? [])];
          if (!files.length) return;
          event.preventDefault();
          void addFiles(files);
        }}
      >
        {hasMedia && (
          <PromptInputAttachments className="-order-2 min-w-0 basis-full p-0.5">
            <div
              aria-label="待发送附件"
              className="-m-2 flex gap-2 overflow-x-auto p-2"
              role="group"
            >
              {comments.map((item, index) => (
                <CommentCard
                  item={item}
                  key={`${index}:${item.quote}`}
                  image={
                    item.image
                      ? { src: chatMediaUrl(item.image.id), alt: item.image.name }
                      : undefined
                  }
                  onOpenImage={item.image ? () => setPreviewing(item.image!) : undefined}
                  onRemove={() => {
                    if (item.image)
                      onChange((current) => {
                        for (const [token, , id] of matchChatImageTokens(current))
                          if (id === item.image!.id) current = current.replace(token, '');
                        return current;
                      });
                    onCommentsChange(comments.filter((_, at) => at !== index));
                  }}
                />
              ))}
              {attachments.map((item) => (
                <ComposerCard
                  key={item.id}
                  onRemove={() => onRemoveAttachment(item.id)}
                  removeLabel={`移除附件 ${item.name}`}
                >
                  <div className={composerCardLayout} title={item.name}>
                    <ComposerCardBody icon={<FileIcon path={item.name} />} label={item.name}>
                      <FileThumbnail
                        fallback={
                          <p className={composerCardText}>{formatBytes(item.size) ?? '0 B'}</p>
                        }
                        name={item.name}
                        size={item.size}
                        url={chatMediaUrl(item.id)}
                      />
                    </ComposerCardBody>
                  </div>
                </ComposerCard>
              ))}
              {loading.map((item) => (
                <ComposerCard
                  key={item.key}
                  onRemove={() => cancel(item.key)}
                  removeLabel={`取消添加 ${item.name}`}
                >
                  <div aria-busy="true" className={composerCardLayout} title={item.name}>
                    <ComposerCardBody icon={<FileIcon path={item.name} />} label={item.name}>
                      <Skeleton className="size-full" wave />
                    </ComposerCardBody>
                  </div>
                </ComposerCard>
              ))}
              {images
                .filter(([, , id]) => !comments.some((comment) => comment.image?.id === id))
                .map(([token, name, id], index) => (
                  <ComposerImage
                    id={id!}
                    key={`${id}-${index}`}
                    name={name || '图片'}
                    onOpen={() => setPreviewing({ id: id!, name: name || '图片' })}
                    onRemove={() => onChange((current) => current.replace(token, ''))}
                  />
                ))}
            </div>
          </PromptInputAttachments>
        )}
        <ComposerEditor
          inlineHint={inlineHint}
          className={cn(
            'min-w-0',
            expanded
              ? 'basis-full px-2 py-1'
              : 'flex-1 @max-sm:basis-full @max-sm:px-2 @max-sm:py-1',
            hasMedia && 'pt-0',
          )}
          handleRef={editorRef}
          menu={menuApi}
          menuAria={{
            activeId: menuOpen && index < items.length ? menuOptionId(index) : null,
            listId: menuListId,
            open: menuOpen,
          }}
          onChange={(text, nextTokens) =>
            onChange(
              (current) =>
                text +
                matchChatImageTokens(current)
                  .map(([token]) => token)
                  .join(''),
              nextTokens,
            )
          }
          onCaret={handleCaret}
          onDropHandled={() => setDragging(false)}
          onFiles={(files) => void addFiles(files)}
          onSend={() => {
            if (canSend && !modelUnavailable) send();
          }}
          placeholderText={sidechat ? '顺便问一句…' : '有什么可以帮你？'}
          referenceOptions={referenceOptions}
          tokens={tokens}
          value={value}
        />
        <ChatComposerMenu
          className={expanded ? '' : '-order-1 @max-sm:order-none'}
          size={embedded ? 'md' : 'lg'}
          allowProjectSwitch={hero}
          projectId={projectId}
          onSelectProject={onSelectProject}
          projectSwitching={projectSwitching}
          connectors={availableConnectors}
          connectorsFailed={connectorsFailed}
          connectorsLoading={connectorsLoading}
          onConnector={insertConnector}
          onReference={insertMention}
          onSkill={(skill) =>
            insertPromptToken({ kind: 'skill', name: skill.name, origin: skill.origin })
          }
          onUpload={() => fileInputRef.current?.click()}
          onLibrary={LibraryPicker && (() => setLibraryOpen(true))}
          searchEntries={searchEntries}
          searchFailed={searchFailed}
          searchSelectedId={searchSelectedId}
          onRefreshSearch={() => void refreshSearch()}
          onSelectSearch={sidechat ? undefined : (id) => void selectSearchEntry(id)}
          permissionMode={permissionMode}
        />
        {permissionOnRight && contextIndicator}
        {permissionMode && onPermissionMode && !sidechat && (
          <ChatPermissionPicker
            mode={permissionMode}
            sessionId={sessionId}
            onSelect={onPermissionMode}
            side={hero ? 'bottom' : 'top'}
          />
        )}
        <PromptInputToolbar className="ml-auto min-w-0 shrink-0 justify-end">
          {tasks.length > 0 && onStopTask && (
            <BackgroundTasks
              formatElapsed={formatDuration}
              onOpenSubagent={(taskId) => void openSubagent(taskId, navigate)}
              onStop={onStopTask}
              tasks={tasks}
            />
          )}
          {!permissionOnRight && contextIndicator}
          {configured && !sidechat && (
            <ChatModelPicker
              effort={effort}
              effortLevels={effortLevels}
              expanded={expanded}
              model={model}
              modelUnavailable={modelUnavailable}
              onEffortSelect={onEffortSelect}
              onModelSelect={onModelSelect}
              providerId={providerId}
              side={hero ? 'bottom' : 'top'}
            />
          )}
          <PromptInputSubmit
            onSend={send}
            onStop={onStop}
            sendable={sendable}
            sendTitle={modelUnavailable ? '这个会话的模型已停用，请先另选模型' : '发送'}
            size={embedded ? 'icon' : 'icon-lg'}
            stoppable={stoppable}
          />
        </PromptInputToolbar>
        {menuOpen && (
          <PromptInputMenu
            activeIndex={index}
            id={menuListId}
            itemCount={items.length}
            separatorBefore={separatorBefore}
            side={hero ? 'bottom' : 'top'}
          >
            {items.map((item, position) => [
              position === separatorBefore && <PromptInputMenuSeparator key="separator" />,
              <PromptInputMenuItem
                icon={
                  menu?.kind === 'mention' ? (
                    <FileText className="size-4 shrink-0 text-ink-2" />
                  ) : menu?.kind === 'session' ? (
                    <MessageSquare className="size-4 shrink-0 text-ink-2" />
                  ) : 'icon' in item ? (
                    <item.icon className="size-4 shrink-0 text-ink-2" />
                  ) : null
                }
                id={menuOptionId(position)}
                key={'name' in item ? item.name : item.key}
                onHover={() => setIndex(position)}
                onSelect={() => handleSelect(position)}
                selected={position === index}
                title={'name' in item && 'session' in item ? item.hint : undefined}
              >
                {'name' in item && 'session' in item ? (
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-ui-body">
                    <span className="shrink-0 text-ink">/{item.name}</span>
                    {item.argumentHint && (
                      <span className="min-w-0 truncate text-ink-2">{item.argumentHint}</span>
                    )}
                  </span>
                ) : 'name' in item ? (
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-ui-body">
                    <span className="shrink-0 text-ink">{item.name}</span>
                    <span className="min-w-0 truncate text-ui-subhead text-ink-2">{item.hint}</span>
                  </span>
                ) : item.session ? (
                  <span className="min-w-0 flex-1 truncate text-ui-body text-ink">
                    {item.title}
                  </span>
                ) : (
                  <MentionTitle title={item.title} />
                )}
              </PromptInputMenuItem>,
            ])}
          </PromptInputMenu>
        )}
      </PromptInput>
      {showAgentActions && agentActions.length > 0 && !previewed && (
        <div
          className={cn(
            'mt-app-gap grid gap-1 pl-1',
            (draft.length > 0 || attachments.length > 0 || comments.length > 0) && 'invisible',
          )}
        >
          {agentActions.map(({ icon: Icon, label, prompt }) => (
            <Button
              className="group h-row-regular w-full justify-start gap-3 rounded-control px-3 text-ui-body focus-visible:bg-hover focus-visible:text-ink"
              key={label}
              onClick={() => appendPrompt(prompt)}
              variant="ghost"
            >
              <span aria-hidden className="grid size-5 shrink-0 place-items-center">
                <Icon className="size-5 group-hover:hidden group-focus-visible:hidden" />
                <PlayIcon className="hidden size-5 text-accent-ink group-hover:block group-focus-visible:block" />
              </span>
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
  return previewed ? (
    <ImageViewer
      footer={composer}
      images={[{ src: chatMediaUrl(previewed.id), title: previewed.name, mediaId: previewed.id }]}
      index={0}
      onClose={() => setPreviewing(null)}
      onDownload={() => chatClient.saveChatImage({ id: previewed.id, name: previewed.name })}
    />
  ) : (
    composer
  );
}

function MentionTitle({ title }: { title: string }) {
  const at = title.lastIndexOf('/');
  const dir = at < 0 ? '' : title.slice(0, at + 1);
  const name = at < 0 ? title : title.slice(at + 1);
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-ui-body">
      <span className="shrink-0 text-ink">{name}</span>
      {dir && <span className="min-w-0 truncate text-ui-subhead text-ink-2">{dir}</span>}
    </span>
  );
}
