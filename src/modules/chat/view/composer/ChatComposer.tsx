import { t as i18nT } from '../../../../core/protocol/i18n';
import { useChatDisplay } from '../display-settings';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathRoundedSquareIcon,
  ArrowsPointingInIcon,
  CalendarDaysIcon,
  ChatBubbleLeftEllipsisIcon,
  CommandLineIcon,
  ChatBubbleLeftIcon as MessageSquare,
  ClipboardDocumentListIcon,
  CodeBracketIcon,
  DocumentTextIcon as FileText,
  EnvelopeIcon,
  FlagIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeAltIcon as Globe,
  LinkIcon,
  PaperClipIcon,
  PhotoIcon,
  PlayIcon as ResumeIcon,
  PlusIcon,
  PuzzlePieceIcon,
  ShareIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import { PlayIcon } from '@heroicons/react/24/solid';
import {
  ConnectorAppIcon,
  useConnectorAccounts,
  useConnectorCatalog,
  type ConnectorApp,
} from '../../../connectors/view';
import { cn } from '../../../../ui/cn';
import { Button } from '../../../../ui/Button';
import { FileIcon } from '../../../../ui/FileIcon';
import { LibraryIcon } from '../../../../ui/LibraryIcon';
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
import {
  PromptInput,
  PromptInputAttachments,
  PromptInputMenu,
  PromptInputMenuGroup,
  PromptInputMenuItem,
  PromptInputNotice,
  PromptInputSubmit,
  PromptInputToolbar,
} from '../../../../ui/agent/PromptInput';
import { useChatTabSource } from '../ChatSource';
import type {
  ChatMediaView,
  ContextUsageView,
  PermissionMode,
} from '../../../../core/protocol/agent';
import type { LlmProviderView } from '../../../../core/protocol/llm';
import {
  parseSessionCommand,
  SESSION_COMMANDS,
  type SessionCommandName,
} from '../../../../core/protocol/agent';
import {
  CHAT_ATTACHMENT_MAX,
  chatFileKindOfFile,
  chatImageToken,
  INLINE_IMAGE_MAX,
  matchChatImageTokens,
  parseChatBlocks,
} from '../../../../core/protocol/chat-input';
import type { ChatReference } from '../tab/use-chat';
import type { ChatDraftComment } from './drafts';
import { useSendShortcuts, type SendMode, type SendShortcut } from './send-shortcuts';
import { ComposerEditor, type ComposerEditorHandle } from './ComposerEditor';
import { ImageViewer } from '../reply/ReplyImageViewer';
import { chatMediaUrl } from '../reply/reply-images';
import type { ChatToken, ChatTokenPosition } from '../../../../core/protocol/chat-input';
import { commandArgumentHint } from './command-arguments';
import { SkillIcon } from './SkillIcon';
import { visibleComposerSkills } from './skill-tokens';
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

const sessionCommandIcons: Record<SessionCommandName, typeof CommandLineIcon> = {
  new: PlusIcon,
  fork: ShareIcon,
  connector: PuzzlePieceIcon,
  goal: FlagIcon,
  plan: ClipboardDocumentListIcon,
  review: CodeBracketIcon,
  compact: ArrowsPointingInIcon,
  autocompact: ArrowPathRoundedSquareIcon,
  name: TagIcon,
  btw: ChatBubbleLeftEllipsisIcon,
};

const connectorActions = [
  {
    slug: 'gmail',
    icon: EnvelopeIcon,
    label: 'chat.view_unread_messages_in',
    prompt: 'chat.help_me_review_my',
  },
  {
    slug: 'outlook',
    icon: EnvelopeIcon,
    label: 'chat.check_outlook_unread_messages',
    prompt: 'chat.help_me_review_recent',
  },
  {
    slug: 'googlecalendar',
    icon: CalendarDaysIcon,
    label: 'chat.view_today_s_schedule',
    prompt: 'chat.help_me_see_today',
  },
  {
    slug: 'googledrive',
    icon: FolderOpenIcon,
    label: 'chat.find_google_drive_files',
    prompt: 'chat.please_find_these_files',
  },
  {
    slug: 'slack',
    icon: MessageSquare,
    label: 'chat.search_slack_messages',
    prompt: 'chat.please_search_this_topic',
  },
  {
    slug: 'notion',
    icon: FileText,
    label: 'chat.find_the_notion_page',
    prompt: 'chat.please_find_these_pages',
  },
  {
    slug: 'github',
    icon: FolderOpenIcon,
    label: 'chat.query_github_repository',
    prompt: 'chat.check_out_this_github',
  },
];

type MenuState = { kind: 'command' | 'mention'; query: string; start: number } | null;
type MenuItem =
  | ChatReference
  | ({ id: string; name: string; icon: ReactNode; hint?: string } & (
      | { action: 'upload' | 'folder' | 'library' }
      | { value: string | ChatToken; command?: SessionCommandName }
    ));

const fileActions = [
  { id: 'upload', name: 'chat.add_local_file', Icon: PaperClipIcon },
  { id: 'folder', name: 'chat.add_local_folder', Icon: FolderIcon },
  { id: 'library', name: 'chat.add_from_data_space', Icon: LibraryIcon },
] as const;

function menuItemKey(item: MenuItem) {
  return 'id' in item ? item.id : item.key;
}

function detectMenu(text: string, caret: number): MenuState {
  const before = text.slice(0, caret);
  const slash = /(?:^|\s)\/([^\s]{0,30})$/.exec(before);
  if (slash) return { kind: 'command', query: slash[1]!, start: caret - slash[1]!.length - 1 };
  const mention = /(?:^|\s)@([^\s@]{0,50})$/.exec(before);
  if (mention)
    return { kind: 'mention', query: mention[1]!, start: caret - mention[1]!.length - 1 };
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
    <ComposerCard onRemove={onRemove} removeLabel={i18nT('chat.remove_image', { value0: name })}>
      {url ? (
        <button
          aria-label={i18nT('chat.zoom_in_to_view', { value0: name })}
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
  onResume,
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
  onAddReferenceFolder,
  onRemoveAttachment,
  contextUsage = null,
  notice = null,
  onDismissNotice,
  hero = false,
  newSession = false,
  context = null,
  projectId = null,
  onSelectProject,
  projectSwitching = false,
  hideAgentActions = false,
  embedded = false,
  sidechat = false,
  permissionMode = null,
  onPermissionMode,
  sessionId = null,
}: {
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
  onSend: (mode: SendMode) => void;
  onStop: () => void;
  onResume?: () => void;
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
  onAddReferenceFolder?: (path: string) => void;
  onRemoveAttachment: (id: string) => void;
  contextUsage?: ContextUsageView | null;
  hero?: boolean;
  newSession?: boolean;
}) {
  const { LibraryPicker, navigate } = useChatTabSource();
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
  const compactPermissions =
    embedded && configured && permissionMode && onPermissionMode && !sidechat
      ? { mode: permissionMode, sessionId, onSelect: onPermissionMode }
      : undefined;
  const inlineHint = sidechat ? null : commandArgumentHint(value);
  const [menu, setMenu] = useState<MenuState>(null);
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);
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
    enabled: !sidechat && Boolean(window.nisyro),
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
      .map((action) => ({
        action: { ...action, label: i18nT(action.label), prompt: i18nT(action.prompt) },
        order: Math.random(),
      }))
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
    enabled: showAgentActions && Boolean(window.nisyro),
  });
  const { data: skills } = useQuery({
    queryKey: ['capabilities', 'skills'],
    queryFn: () => capabilitiesClient.listSkills(),
    enabled:
      Boolean(window.nisyro) &&
      (menu?.kind === 'command' || (showAgentActions && !context?.remote)),
  });
  const agentActions = [
    ...connectorOrder.map((action) => ({ ...action, available: connectedApps.has(action.slug) })),
    {
      icon: LinkIcon,
      label: i18nT('chat.summary_page'),
      prompt: i18nT('chat.please_read_and_summarize'),
      available: capabilities?.some(({ name, enabled }) => name === 'web_fetch' && enabled),
    },
    {
      icon: Globe,
      label: i18nT('chat.search_the_web'),
      prompt: i18nT('chat.please_search_online'),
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
    const submit = toolbar?.lastElementChild as HTMLElement | null | undefined;
    if (!editor || !toolbar || !add || !submit) return unsubscribe;

    const lineContents = document.createRange();
    const measure = () => {
      const line = editor.querySelector<HTMLElement>('.cm-line');
      if (!line || !prompt.clientWidth) return;
      const permission = prompt.querySelector<HTMLElement>('[data-slot="composer-permission"]');
      const modelName = toolbar.querySelector<HTMLElement>('[data-slot="composer-model-name"]');
      const compactTrigger = toolbar.querySelector<HTMLElement>(
        '[data-slot="compact-settings-width"]',
      );
      const { paddingLeft, paddingRight, columnGap } = getComputedStyle(prompt);
      const toolbarGap = parseFloat(getComputedStyle(toolbar).columnGap);
      const controlsWidth = compactTrigger
        ? compactTrigger.offsetWidth + submit.offsetWidth + toolbarGap
        : toolbar.offsetWidth -
          (modelName?.offsetWidth
            ? modelName.offsetWidth +
              parseFloat(getComputedStyle(modelName.parentElement!).columnGap)
            : 0) +
          (permission ? permission.offsetWidth + parseFloat(columnGap) : 0);
      const inlineWidth =
        prompt.clientWidth -
        parseFloat(paddingLeft) -
        parseFloat(paddingRight) -
        add.offsetWidth -
        controlsWidth -
        2 * parseFloat(columnGap);
      lineContents.selectNodeContents(line);
      const twoLineHeight = 2 * parseFloat(getComputedStyle(line).lineHeight);
      setWrapped(
        line.getBoundingClientRect().height >= Math.floor(twoLineHeight) ||
          lineContents.getBoundingClientRect().width > inlineWidth,
      );
    };
    const contentObserver = new MutationObserver(measure);
    contentObserver.observe(editor, { childList: true, subtree: true, characterData: true });
    const sizeObserver = new ResizeObserver(measure);
    for (const element of [prompt, editor, toolbar, add, submit]) sizeObserver.observe(element);
    return () => {
      contentObserver.disconnect();
      sizeObserver.disconnect();
      unsubscribe();
    };
  };

  const commandItems: MenuItem[] =
    menu?.kind === 'command'
      ? [
          ...(sidechat || value.slice(0, menu.start).trim() ? [] : SESSION_COMMANDS)
            .filter(
              (command) =>
                (!newSession || 'showInNewSession' in command) &&
                (command.name.startsWith(menu.query) ||
                  i18nT(command.label).startsWith(menu.query)),
            )
            .map(({ name, label, description }) => {
              const Icon = sessionCommandIcons[name];
              const text = i18nT(label);
              return {
                id: name,
                name: text,
                value: `/${text} `,
                icon: <Icon className="size-4 shrink-0 text-ink-2" />,
                hint: i18nT(description),
                command: name,
              };
            }),
          ...(customCommands ?? [])
            .filter(({ name }) => name.includes(menu.query))
            .map(({ id, name, prompt }) => ({
              id,
              name,
              value: prompt,
              hint: prompt,
              icon: <CommandLineIcon className="size-4 shrink-0 text-ink-2" />,
            })),
        ]
      : [];
  const uploadFiles = () => fileInputRef.current?.click();
  const openLibrary = () => setLibraryOpen(true);
  const pickReferenceFolder = async () => {
    const editor = editorRef.current;
    if (!sessionId) return;
    try {
      const path = await chatClient.pickReferenceFolder(sessionId);
      if (!path || !editor || editor !== editorRef.current) return;
      onAddReferenceFolder?.(path);
      editor.insertAt(editor.selectionStart(), `@${path} `);
      editor.focus();
    } catch (error) {
      setFileError(errorMessage(error));
    }
  };
  const query = menu?.query.toLowerCase() ?? '';
  const localizedFileActions = fileActions.map((action) => ({
    ...action,
    name: i18nT(action.name),
  }));
  const matchingReferences =
    menu && menu.kind !== 'command'
      ? referenceOptions.filter((option) => option.title.toLowerCase().includes(query))
      : [];
  const sessionItems = matchingReferences.filter((option) => option.session).slice(0, 8);
  const fileItems = matchingReferences
    .filter((option) => !option.session && !option.key.endsWith('/'))
    .slice(0, 8);
  const menuGroups: { label: string; items: MenuItem[] }[] =
    menu?.kind === 'command'
      ? [
          { label: i18nT('chat.command'), items: commandItems },
          {
            label: i18nT('chat.connector'),
            items: connectorProvider
              ? (availableConnectors ?? [])
                  .filter(
                    ({ name, slug }) =>
                      name.toLowerCase().includes(query) || slug.toLowerCase().includes(query),
                  )
                  .map((app) => ({
                    id: `connector:${app.slug}`,
                    name: app.name,
                    value: { kind: 'connector', provider: connectorProvider, ...app },
                    icon: <ConnectorAppIcon logo={app.logo} size="xs" />,
                  }))
              : [],
          },
          {
            label: i18nT('chat.skills'),
            items: visibleComposerSkills(skills, projectId)
              .filter(({ name }) => name.toLowerCase().includes(query))
              .map((skill) => ({
                id: `skill:${skill.name}`,
                name: skill.name,
                value: { kind: 'skill', name: skill.name, origin: skill.origin },
                icon: <SkillIcon skill={skill} size="xs" />,
                hint: skill.description,
              })),
          },
        ]
      : menu?.kind === 'mention'
        ? [
            {
              label: i18nT('chat.add_files'),
              items: localizedFileActions
                .filter(
                  ({ id, name }) =>
                    name.includes(query) &&
                    (id !== 'folder' || (sessionId && onAddReferenceFolder)) &&
                    (id !== 'library' || LibraryPicker),
                )
                .map(({ id, name, Icon }) => ({
                  id,
                  name,
                  action: id,
                  icon: <Icon className="size-4 shrink-0 text-ink-2" />,
                })),
            },
            { label: i18nT('chat.session'), items: sessionItems },
            { label: i18nT('chat.local_file'), items: fileItems },
          ]
        : [];
  const visibleGroups = menuGroups.filter((group) => group.items.length);
  const items = visibleGroups.flatMap((group) => group.items);
  const groupStarts = visibleGroups.map((group) => items.indexOf(group.items[0]!));
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => menuItemKey(item) === activeItemKey),
  );
  const menuOpen = items.length > 0;

  const handleCaret = (text: string, caret: number) => {
    if (fileError) setFileError(null);
    const next = detectMenu(text, caret);
    const kindChanged = next?.kind !== menu?.kind;
    const queryChanged = next?.query !== menu?.query;
    if (kindChanged || queryChanged) setActiveItemKey(null);
    setMenu(next);
  };

  const handleSelect = (position: number) => {
    const item = items[position];
    if (!menu || !item) return;
    const caret = editorRef.current?.selectionStart() ?? value.length;
    if ('action' in item) {
      editorRef.current?.replaceRange(menu.start, caret, '');
      setMenu(null);
      setActiveItemKey(null);
      editorRef.current?.focus();
      if (item.action === 'folder') void pickReferenceFolder();
      else if (item.action === 'library') openLibrary();
      else uploadFiles();
      return;
    }
    const insert = 'value' in item ? item.value : `@${item.title} `;
    const opensConnectors = 'command' in item && item.command === 'connector';
    if (opensConnectors) {
      if (navigate({ page: 'connectors' })) editorRef.current?.replaceRange(menu.start, caret, '');
    } else if (typeof insert === 'string')
      editorRef.current?.replaceRange(menu.start, caret, insert);
    else editorRef.current?.replaceWithToken(menu.start, caret, insert);
    setMenu(null);
    setActiveItemKey(null);
    if (!opensConnectors) editorRef.current?.focus();
  };

  const insertMention = () => {
    const caret = editorRef.current?.selectionStart() ?? value.length;
    const prefix = caret > 0 && !/\s/.test(value[caret - 1]!) ? ' ' : '';
    editorRef.current?.insertAt(caret, `${prefix}@`);
    editorRef.current?.focus();
  };

  const insertPromptToken = (token: ChatToken) => {
    const caret = editorRef.current?.selectionStart() ?? value.length;
    editorRef.current?.replaceWithToken(caret, caret, token);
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
    if (!window.nisyro) return;
    let imageCount = images.length;
    let attachmentCount = attachments.length + loading.length;
    const attachedIds = attachments.map(({ id }) => id);
    const batchHashes = new Set<string>();
    for (const file of files) {
      const kind = await chatFileKindOfFile(file);
      if (kind === 'image' && imageCount >= INLINE_IMAGE_MAX) {
        setFileError(
          i18nT('chat.add_at_most_images', {
            value0: INLINE_IMAGE_MAX,
          }),
        );
        continue;
      }
      if (kind !== 'image' && attachmentCount >= CHAT_ATTACHMENT_MAX) {
        setFileError(i18nT('chat.maximum_attachments', { value0: CHAT_ATTACHMENT_MAX }));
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
        setActiveItemKey(null);
        return true;
      }
      if (key === 'down') {
        setActiveItemKey(menuItemKey(items[(activeIndex + 1) % items.length]!));
        return true;
      }
      if (key === 'up') {
        setActiveItemKey(menuItemKey(items[(activeIndex - 1 + items.length) % items.length]!));
        return true;
      }
      handleSelect(activeIndex);
      return true;
    },
  };

  const canSend =
    value.trim().length > 0 ||
    images.length > 0 ||
    attachments.length > 0 ||
    loading.length > 0 ||
    comments.length > 0;
  const { queueKey, sendKey } = useSendShortcuts();
  const showContext = useChatDisplay((state) => state.showContext);

  const command = sidechat ? null : parseSessionCommand(value);
  const sendsWithoutModel =
    command?.name === 'new' ||
    command?.name === 'fork' ||
    command?.name === 'connector' ||
    (command?.name === 'goal' && !command.args);
  const resume = !busy && !canSend ? onResume : undefined;
  const sendable =
    (sendsWithoutModel || (configured && !modelUnavailable)) &&
    !projectSwitching &&
    (canSend || !!resume);
  const stoppable = busy && (sidechat || !canSend);
  const runningInput = busy && !sidechat && canSend && !command;
  const send = (key: SendShortcut) => {
    if (resume) {
      if (sendable && key === 'Enter') resume();
    } else if (loading.length) setFileError(i18nT('chat.the_attachment_is_still'));
    else onSend(runningInput && key === queueKey ? 'queue' : 'insert');
  };
  const primaryLabel = resume
    ? i18nT('chat.continue_task')
    : runningInput
      ? queueKey === 'Enter'
        ? i18nT('chat.queue')
        : i18nT('chat.insert')
      : i18nT('chat.send');

  const selectSearchEntry = async (id: string | null) => {
    if (!window.nisyro) return;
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
    <div
      className={cn(
        'relative',
        hero && 'z-raised',
        previewed && 'mt-13 w-full max-w-138 shrink-0 text-ink',
      )}
    >
      {embedded ? (
        <>
          {hasNotice && <div className="pt-1">{extras}</div>}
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
        dropHint={i18nT('chat.release_to_add_a')}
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
              aria-label={i18nT('chat.attachments_to_be_sent')}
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
                  removeLabel={i18nT('chat.remove_attachment', { value0: item.name })}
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
                  removeLabel={i18nT('chat.cancel_adding', { value0: item.name })}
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
                    name={name || i18nT('chat.pictures_2')}
                    onOpen={() =>
                      setPreviewing({ id: id!, name: name || i18nT('chat.pictures_2') })
                    }
                    onRemove={() => onChange((current) => current.replace(token, ''))}
                  />
                ))}
            </div>
          </PromptInputAttachments>
        )}
        <ComposerEditor
          inlineHint={inlineHint}
          sessionCommands={!sidechat}
          className={cn(
            'min-w-0',
            expanded
              ? 'basis-full px-2 py-1'
              : compactPermissions
                ? 'flex-1'
                : 'flex-1 @max-sm:basis-full @max-sm:px-2 @max-sm:py-1',
            hasMedia && 'pt-0',
          )}
          handleRef={editorRef}
          menu={menuApi}
          menuAria={{
            activeId: menuOpen ? menuOptionId(activeIndex) : null,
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
          onSend={(key) => {
            if (resume || (canSend && (sendsWithoutModel || !modelUnavailable))) send(key);
          }}
          placeholderText={sidechat ? i18nT('chat.by_the_way') : i18nT('chat.how_can_i_help')}
          referenceOptions={referenceOptions}
          tokens={tokens}
          value={value}
        />
        <ChatComposerMenu
          className={
            expanded ? '' : compactPermissions ? '-order-1' : '-order-1 @max-sm:order-none'
          }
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
          onUpload={uploadFiles}
          onLibrary={LibraryPicker && openLibrary}
          searchEntries={searchEntries}
          searchFailed={searchFailed}
          searchSelectedId={searchSelectedId}
          onRefreshSearch={() => void refreshSearch()}
          onSelectSearch={sidechat ? undefined : (id) => void selectSearchEntry(id)}
          permissionMode={permissionMode}
        />
        {permissionMode && onPermissionMode && !sidechat && (!compactPermissions || expanded) && (
          <ChatPermissionPicker
            mode={permissionMode}
            sessionId={sessionId}
            onSelect={onPermissionMode}
            side={hero ? 'bottom' : 'top'}
          />
        )}
        <PromptInputToolbar className="ml-auto min-w-0 shrink-0 justify-end">
          {compactPermissions && (
            <span
              aria-hidden="true"
              className="pointer-events-none invisible absolute w-control-xs touch:min-w-control-lg"
              data-slot="compact-settings-width"
            />
          )}
          {configured && !sidechat && (
            <ChatModelPicker
              compactPermissions={expanded ? undefined : compactPermissions}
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
            contextUsage={
              showContext && configured && contextUsage
                ? { usage: contextUsage, cacheHitRate: cacheHitRateText(contextUsage) }
                : undefined
            }
            onSend={() => send('Enter')}
            sendIcon={resume ? <ResumeIcon viewBox="-2.9 -1.2 26.4 26.4" /> : undefined}
            sendLabel={primaryLabel}
            onStop={onStop}
            sendable={sendable}
            sendTitle={
              modelUnavailable && !sendsWithoutModel
                ? i18nT('chat.the_model_for_this')
                : runningInput || resume
                  ? `${primaryLabel} (${sendKey})`
                  : i18nT('chat.send_2', { value0: sendKey })
            }
            size={embedded ? 'icon' : 'icon-lg'}
            stoppable={stoppable}
          />
        </PromptInputToolbar>
        {menuOpen && (
          <PromptInputMenu
            activeIndex={activeIndex}
            groupStarts={groupStarts}
            id={menuListId}
            itemCount={items.length}
            onClose={() => menuApi.onKey('close')}
          >
            {visibleGroups.map((group, groupIndex) => {
              const start = groupStarts[groupIndex]!;
              const rows = group.items.map((item, offset) => {
                const position = start + offset;
                const key = menuItemKey(item);
                const isCommand = 'value' in item && typeof item.value === 'string';
                return (
                  <PromptInputMenuItem
                    icon={
                      'icon' in item ? (
                        item.icon
                      ) : item.session ? (
                        <MessageSquare className="size-4 shrink-0 text-ink-2" />
                      ) : (
                        <FileText className="size-4 shrink-0 text-ink-2" />
                      )
                    }
                    id={menuOptionId(position)}
                    key={key}
                    onHover={() => setActiveItemKey(key)}
                    onSelect={() => handleSelect(position)}
                    selected={position === activeIndex}
                    title={'name' in item ? item.hint : undefined}
                  >
                    {'name' in item ? (
                      <span
                        className={cn(
                          'flex min-w-0 flex-1 items-baseline text-ui-body',
                          isCommand ? 'justify-between gap-3' : 'gap-3',
                        )}
                      >
                        <span
                          className={cn('truncate text-ink', item.hint && 'max-w-1/2 shrink-0')}
                        >
                          {item.name}
                        </span>
                        {item.hint && (
                          <span
                            className={cn('min-w-0 truncate text-ink-2', isCommand && 'text-right')}
                          >
                            {item.hint}
                          </span>
                        )}
                      </span>
                    ) : item.session ? (
                      <span className="min-w-0 flex-1 truncate text-ui-body text-ink">
                        {item.title}
                      </span>
                    ) : (
                      <MentionTitle title={item.title} />
                    )}
                  </PromptInputMenuItem>
                );
              });
              return (
                <PromptInputMenuGroup
                  key={group.label}
                  label={group.label}
                  start={start}
                  groupIndex={groupIndex}
                >
                  {rows}
                </PromptInputMenuGroup>
              );
            })}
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
