import { t as i18nT } from './i18n';
import { z } from 'zod';
import { SNIFF_BYTES, formatByName, imageMimeOf, isTextContent } from './files';

export const CHAT_TOKEN_CHARACTER = '\uFFFC';

export const chatTokenSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('skill'),
    name: z.string().min(1).max(255),
    origin: z.enum(['builtin', 'user', 'project']),
  }),
  z.object({
    kind: z.literal('connector'),
    provider: z.enum(['composio', 'pipedream']),
    slug: z.string().min(1).max(255),
    name: z.string().min(1).max(255),
    logo: z.string().max(8192),
  }),
  z.object({
    kind: z.literal('site'),
    id: z.string().min(1).max(255),
    name: z.string().min(1).max(255),
  }),
]);

export const chatTokenPositionSchema = z.object({
  at: z.number().int().nonnegative(),
  token: chatTokenSchema,
});

export type ChatToken = z.infer<typeof chatTokenSchema>;
export type ChatTokenPosition = z.infer<typeof chatTokenPositionSchema>;

export const chatTokenSliceSchema = z
  .object({
    text: z.string().max(20000),
    tokens: z.array(chatTokenPositionSchema).max(100),
  })
  .refine(({ text, tokens }) => validChatTokenPositions(text, tokens));

export function validChatTokenPositions(text: string, tokens: readonly ChatTokenPosition[] = []) {
  const content = chatInputText(text);
  return tokens.every(
    ({ at }, index) =>
      content[at] === CHAT_TOKEN_CHARACTER && (index === 0 || at > tokens[index - 1]!.at),
  );
}

export function chatInputText(text: string): string {
  return parseChatBlocks(text)
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('');
}

export function chatInputParts(text: string, tokens: readonly ChatTokenPosition[] = []) {
  const parts: ({ kind: 'text'; text: string } | ChatToken)[] = [];
  let cursor = 0;
  for (const { at, token } of tokens) {
    if (at > cursor) parts.push({ kind: 'text', text: text.slice(cursor, at) });
    parts.push(token);
    cursor = at + 1;
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) });
  return parts;
}

export function chatInputLabel(text: string, tokens?: readonly ChatTokenPosition[]): string {
  return chatInputParts(chatInputText(text), tokens)
    .map((part) => (part.kind === 'text' ? part.text : part.name))
    .join('');
}

export function joinChatInputs(
  inputs: readonly { text: string; tokens?: readonly ChatTokenPosition[] }[],
) {
  let text = '';
  let offset = 0;
  const tokens: ChatTokenPosition[] = [];
  for (const input of inputs) {
    if (!input.text.trim()) continue;
    if (text) {
      text += '\n\n';
      offset += 2;
    }
    tokens.push(...(input.tokens ?? []).map((item) => ({ ...item, at: item.at + offset })));
    text += input.text;
    offset += chatInputText(input.text).length;
  }
  return { text, tokens };
}

export const INLINE_IMAGE_MAX = 6;
export const CHAT_ATTACHMENT_MAX = 5;
export const CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const CHAT_TEXT_ATTACHMENT_MAX_BYTES = 1024 * 1024;
export const CHAT_DOCUMENT_MAX_BYTES = 128 * 1024 * 1024;

const chatImageMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type ChatBlock = { type: 'text'; text: string } | { type: 'image'; id: string; name: string };

const chatImageTokenRe =
  /!\[([^\]\n]*)\]\(nisyro-img:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/g;

export function parseChatBlocks(text: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let cursor = 0;
  for (const match of matchChatImageTokens(text)) {
    const index = match.index ?? 0;
    if (index > cursor) blocks.push({ type: 'text', text: text.slice(cursor, index) });
    blocks.push({ type: 'image', id: match[2]!, name: match[1] ?? '' });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) blocks.push({ type: 'text', text: text.slice(cursor) });
  return blocks;
}

export function matchChatImageTokens(text: string): RegExpMatchArray[] {
  return [...text.matchAll(chatImageTokenRe)];
}

export function stripChatImageTokens(text: string): string {
  return text.replace(chatImageTokenRe, '').trim();
}

export function hasChatImages(text: string): boolean {
  return text.search(chatImageTokenRe) !== -1;
}

export function chatImageToken(id: string, name: string): string {
  const alt = name.replace(/[[\]\n]/g, ' ').trim() || i18nT('core.pictures');
  return `![${alt}](nisyro-img:${id})`;
}

export function chatFileKind(
  name: string,
  head: Uint8Array,
  truncated = false,
): 'image' | 'text' | 'document' {
  const format = formatByName(name);
  if (format === 'image' && chatImageMimes.has(imageMimeOf(name) ?? '')) return 'image';
  if (format === 'markdown') return 'text';
  if (format && format !== 'image') return 'document';
  return isTextContent(head, truncated) ? 'text' : 'document';
}

export async function chatFileKindOfFile(file: File): Promise<'image' | 'text' | 'document'> {
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  return chatFileKind(file.name, head, file.size > SNIFF_BYTES);
}
