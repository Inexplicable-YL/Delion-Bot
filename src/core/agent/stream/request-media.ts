import { RequestImageCache } from './request-image-cache';
import { imageDimensions } from '../context/image-tokens';
import type { Api, Model, Message, ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';

const defaultImageCount = 20;
const fallbackImageCount = 4;

type MediaRetry = 'reduce' | 'omit';

export function mediaRetry(message: string): MediaRetry | undefined {
  if (
    /does not support (?:image|vision)|(?:image|vision) (?:inputs? )?(?:is |are )?not supported|only supports text|unsupported (?:image|media) (?:type|format)|invalid (?:base64 |input )?image|could not (?:decode|process) (?:the )?image/i.test(
      message,
    )
  )
    return 'omit';
  if (
    /\b413\b|payload too large|request entity too large|too many images|(?:image|images|image_url) (?:size |dimensions? |count )?(?:too (?:large|big)|exceeds?|must be (?:less|smaller))|maximum (?:number of )?images|at most \d+ images/i.test(
      message,
    )
  )
    return 'reduce';
}

const omission = { type: 'text' as const, text: '[Image omitted due to model request limits]' };
const placeholderBytes = Buffer.byteLength(JSON.stringify(omission));

type ImageGroup = {
  content: (ImageContent | TextContent)[];
  candidates: { index: number; image: ImageContent }[];
};

function prepareImages(messages: Message[]) {
  const projected = messages.slice();
  const groups: ImageGroup[] = [];
  const latestUser = messages.findLastIndex((message) => message.role === 'user');
  let current: ImageGroup | undefined;
  let total = 0;
  let invalid = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (
      (message.role !== 'user' && message.role !== 'toolResult') ||
      typeof message.content === 'string'
    )
      continue;
    if (!message.content.some((block) => block.type === 'image')) continue;
    const content = message.content.slice();
    const group: ImageGroup = { content, candidates: [] };
    projected[i] = { ...message, content };
    for (let index = content.length - 1; index >= 0; index--) {
      const image = content[index]!;
      if (image.type !== 'image') continue;
      total++;
      const size = imageDimensions(image.data);
      if (size) {
        const short = Math.min(size.width, size.height);
        if (short < 8 || Math.max(size.width, size.height) > short * 200) {
          content[index] = {
            type: 'text',
            text: `[Image omitted due to unsupported dimensions: ${size.width}x${size.height}]`,
          };
          invalid++;
          continue;
        }
      }
      content[index] = omission;
      group.candidates.push({ index, image });
    }
    if (i === latestUser) current = group;
    else groups.push(group);
  }
  if (current) groups.unshift(current);
  return { projected, groups, total, invalid };
}

export async function requestMedia(
  messages: Message[],
  model: Model<Api>,
  resize: typeof resizeImage,
  signal: AbortSignal,
  fallback?: MediaRetry,
  cache = new RequestImageCache(),
) {
  signal.throwIfAborted();
  const { projected, groups, total, invalid } = prepareImages(messages);
  const limits = model.inputLimits?.images;
  const capacity = limits?.maxPerRequest ?? defaultImageCount;
  let remaining =
    !model.input.includes('image') || fallback === 'omit'
      ? 0
      : fallback === 'reduce'
        ? Math.min(capacity, fallbackImageCount)
        : capacity;
  const cap = model.inputLimits?.maxRequestBytes ?? 16 * 1024 * 1024;
  const stats = { total, invalid, resized: 0, omitted: total, deferred: 0 };
  if (!total) return { messages, count: 0, stats };
  if (!remaining) return { messages: projected, count: 0, stats };
  let bytes = Math.floor(cap / (fallback ? 2 : 1)) - Buffer.byteLength(JSON.stringify(projected));
  let count = 0;
  for (const { content, candidates } of groups) {
    if (!remaining || bytes <= 0) break;
    let slots = limits?.maxPerMessage ?? Infinity;
    for (const { index, image } of candidates) {
      if (!slots || !remaining || bytes <= 0) break;
      const maxBytes = Math.min(
        limits?.resize?.maxBytes ?? Infinity,
        bytes,
        fallback
          ? Math.min(512 * 1024, Math.floor(image.data.length * 0.75))
          : image.data.length + 1,
      );
      if (maxBytes <= 0) continue;
      const needsResize =
        fallback ||
        limits?.resize?.maxHeight ||
        limits?.resize?.maxWidth ||
        image.data.length > maxBytes;
      const deferredBefore = cache.deferredCount;
      const candidate = needsResize
        ? await cache.resize(image, { ...limits?.resize, maxBytes }, resize, signal)
        : image;
      stats.deferred += cache.deferredCount - deferredBefore;
      signal.throwIfAborted();
      if (!candidate) continue;
      const size =
        candidate.data.length +
        Buffer.byteLength(JSON.stringify({ ...candidate, data: '' })) -
        placeholderBytes;
      if (size > bytes) continue;
      content[index] = candidate;
      if (candidate.data !== image.data || candidate.mimeType !== image.mimeType) stats.resized++;
      bytes -= size;
      slots--;
      remaining--;
      count++;
    }
  }
  stats.omitted -= count;
  return { messages: projected, count, stats };
}
