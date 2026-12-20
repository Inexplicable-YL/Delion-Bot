import { t as i18nT } from '../../../../core/protocol/i18n';
import { create } from 'zustand';
import type { ChatComment, ChatMediaView } from '../../../../core/protocol/agent';
import { chatMediaViewSchema } from '../../../../core/protocol/agent';
import {
  chatTokenPositionSchema,
  validChatTokenPositions,
  type ChatTokenPosition,
  CHAT_ATTACHMENT_MAX,
  INLINE_IMAGE_MAX,
  chatImageToken,
  hasChatImages,
  matchChatImageTokens,
} from '../../../../core/protocol/chat-input';
import { chatClient } from '../client';
import { releaseChatMedia, setChatMediaPreview } from '../reply/media';

export type ChatReference = { key: string; title: string; session?: true };

export type ChatDraftComment = ChatComment & {
  preview?: string;
  image?: Pick<ChatMediaView, 'id' | 'name'>;
};
type ChatDraft = {
  prompt: string;
  tokens?: ChatTokenPosition[];
  referenceFolders?: string[];
  comments?: ChatDraftComment[];
  uploads?: Record<string, string>;
};

export const emptyDraft: ChatDraft = { prompt: '' };
export const emptyAttachments: ChatMediaView[] = [];

const STORAGE_KEY = 'nisyro.session.drafts';
const MAX_SESSIONS = 30;

export function registerChatAttachmentCheck(check: () => boolean): () => void {
  useChatDrafts.setState((state) => ({
    attachmentChecks: new Set(state.attachmentChecks).add(check),
  }));
  return () =>
    useChatDrafts.setState((state) => ({
      attachmentChecks: new Set([...state.attachmentChecks].filter((item) => item !== check)),
    }));
}

export function appendChatComment(sessionId: string, comment: ChatDraftComment): void {
  const { drafts, update } = useChatDrafts.getState();
  update(sessionId, {
    comments: [...(drafts[sessionId]?.comments ?? []), comment],
  });
}

export function addChatReferenceFolder(draftKey: string, path: string): void {
  const { drafts, update } = useChatDrafts.getState();
  const referenceFolders = drafts[draftKey]?.referenceFolders ?? [];
  if (!referenceFolders.includes(path))
    update(draftKey, { referenceFolders: [...referenceFolders, path] });
}

export function appendChatImage(sessionId: string, image: ChatMediaView): void {
  const { drafts, update } = useChatDrafts.getState();
  const prompt = drafts[sessionId]?.prompt ?? '';
  if (matchChatImageTokens(prompt).length >= INLINE_IMAGE_MAX)
    throw new Error(i18nT('chat.add_at_most_images', { value0: INLINE_IMAGE_MAX }));
  setChatMediaPreview(image.id, image.previewUrl);
  update(sessionId, { prompt: prompt + chatImageToken(image.id, image.name) });
}

export function addChatAttachment(sessionId: string, attachment: ChatMediaView): void {
  const { attachments, setAttachments } = useChatDrafts.getState();
  const current = attachments[sessionId] ?? emptyAttachments;
  if (current.some((item) => item.id === attachment.id)) return;
  if (current.length >= CHAT_ATTACHMENT_MAX)
    throw new Error(i18nT('chat.maximum_attachments', { value0: CHAT_ATTACHMENT_MAX }));
  setAttachments(sessionId, [...current, attachment]);
}

export async function addChatUploadToDraft(sessionId: string, path: string): Promise<void> {
  const attachment = await chatClient.stageUpload({ sessionId, path });
  try {
    if (attachment.kind === 'attachment') {
      addChatAttachment(sessionId, attachment);
    } else {
      const { drafts, update } = useChatDrafts.getState();
      const prompt = drafts[sessionId]?.prompt ?? '';
      if (matchChatImageTokens(prompt).length >= INLINE_IMAGE_MAX)
        throw new Error(
          i18nT('chat.add_at_most_images', {
            value0: INLINE_IMAGE_MAX,
          }),
        );
      setChatMediaPreview(attachment.id, attachment.previewUrl);
      update(sessionId, { prompt: prompt + chatImageToken(attachment.id, attachment.name) });
    }
    const { drafts, update } = useChatDrafts.getState();
    update(sessionId, { uploads: { ...drafts[sessionId]?.uploads, [attachment.id]: path } });
  } catch (error) {
    releaseChatMedia([attachment.id]);
    throw error;
  }
}

export async function removeChatUpload(input: { sessionId: string; path: string }): Promise<void> {
  await chatClient.removeUpload(input);
  const { drafts, attachments, setAttachments, update } = useChatDrafts.getState();
  const draft = drafts[input.sessionId] ?? emptyDraft;
  const removed = new Set(
    Object.entries(draft.uploads ?? {}).flatMap(([id, path]) => (path === input.path ? [id] : [])),
  );
  if (!removed.size) return;
  const current = attachments[input.sessionId] ?? emptyAttachments;
  const released = current.filter(({ id }) => removed.has(id)).map(({ id }) => id);
  let prompt = draft.prompt;
  for (const [token, , id] of matchChatImageTokens(prompt))
    if (removed.has(id!)) {
      prompt = prompt.replace(token, '');
      released.push(id!);
    }
  setAttachments(
    input.sessionId,
    current.filter(({ id }) => !removed.has(id)),
  );
  update(input.sessionId, {
    prompt,
    uploads: Object.fromEntries(
      Object.entries(draft.uploads ?? {}).filter(([id]) => !removed.has(id)),
    ),
  });
  releaseChatMedia([...new Set(released)]);
}

export function saveChatDrafts(): void {
  const { drafts, attachments, attachmentChecks } = useChatDrafts.getState();
  if (
    [...attachmentChecks].some((check) => check()) ||
    Object.values(attachments).some((items) => items.length > 0) ||
    Object.values(drafts).some((draft) => hasChatImages(draft.prompt))
  ) {
    throw new Error(i18nT('chat.there_are_unsent_attachments'));
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
}

const isComment = (value: unknown): value is ChatDraftComment =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ChatComment).quote === 'string' &&
  typeof (value as ChatComment).comment === 'string' &&
  ((value as ChatDraftComment).preview === undefined ||
    typeof (value as ChatDraftComment).preview === 'string') &&
  ((value as ChatDraftComment).image === undefined ||
    chatMediaViewSchema.pick({ id: true, name: true }).safeParse((value as ChatDraftComment).image)
      .success);

function loadStored(): Record<string, ChatDraft> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const drafts: Record<string, ChatDraft> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        !key.startsWith('sidechat:') &&
        value &&
        typeof value === 'object' &&
        'prompt' in value &&
        typeof value.prompt === 'string'
      ) {
        const comments =
          'comments' in value && Array.isArray(value.comments) && value.comments.every(isComment)
            ? value.comments
            : [];
        const prompt = value.prompt;
        const tokens = chatTokenPositionSchema
          .array()
          .refine((tokens) => validChatTokenPositions(prompt, tokens))
          .safeParse('tokens' in value ? value.tokens : []);
        const referenceFolders =
          'referenceFolders' in value &&
          Array.isArray(value.referenceFolders) &&
          value.referenceFolders.every((path): path is string => typeof path === 'string')
            ? value.referenceFolders
            : [];
        drafts[key] = {
          prompt: value.prompt,
          ...(comments.length ? { comments } : {}),
          ...(tokens.success && tokens.data.length ? { tokens: tokens.data } : {}),
          ...(referenceFolders.length ? { referenceFolders } : {}),
        };
      }
    }
    return drafts;
  } catch {
    return {};
  }
}

function store(drafts: Record<string, ChatDraft>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch {}
}

function prune(drafts: Record<string, ChatDraft>): Record<string, ChatDraft> {
  const keys = Object.keys(drafts);
  if (keys.length <= MAX_SESSIONS) return drafts;
  const kept = { ...drafts };
  for (const key of keys.slice(0, keys.length - MAX_SESSIONS)) delete kept[key];
  return kept;
}

export const useChatDrafts = create<{
  drafts: Record<string, ChatDraft>;
  attachments: Record<string, ChatMediaView[]>;
  attachmentChecks: ReadonlySet<() => boolean>;
  setAttachments: (sessionId: string, items: ChatMediaView[]) => void;
  update: (sessionId: string, patch: Partial<ChatDraft>) => void;
  clear: (sessionId: string) => void;
}>((set) => ({
  drafts: loadStored(),
  attachments: {},
  attachmentChecks: new Set(),
  setAttachments: (sessionId, items) =>
    set((state) => {
      const attachments = { ...state.attachments };
      if (items.length) attachments[sessionId] = items;
      else delete attachments[sessionId];
      return { attachments };
    }),
  update: (sessionId, patch) =>
    set((state) => {
      const drafts = prune({
        ...state.drafts,
        [sessionId]: { ...(state.drafts[sessionId] ?? emptyDraft), ...patch },
      });
      store(drafts);
      return { drafts };
    }),
  clear: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.drafts)) return state;
      const drafts = { ...state.drafts };
      delete drafts[sessionId];
      store(drafts);
      return { drafts };
    }),
}));
