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

export async function requestMedia(
  messages: Message[],
  model: Model<Api>,
  resize: typeof resizeImage,
  signal: AbortSignal,
  fallback?: MediaRetry,
) {
  const limits = model.inputLimits?.images;
  const capacity = limits?.maxPerRequest ?? defaultImageCount;
  let remaining =
    !model.input.includes('image') || fallback === 'omit'
      ? 0
      : fallback === 'reduce'
        ? Math.min(capacity, fallbackImageCount)
        : capacity;
  const cap = model.inputLimits?.maxRequestBytes ?? 16 * 1024 * 1024;
  const copy = messages.slice();
  let count = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (
      (message.role !== 'user' && message.role !== 'toolResult') ||
      typeof message.content === 'string'
    )
      continue;
    if (!message.content.some((block) => block.type === 'image')) continue;
    copy[i] = {
      ...message,
      content: message.content.map((block) => {
        if (block.type !== 'image') return block;
        count++;
        return { type: 'text' as const, text: '[Image omitted due to model request limits]' };
      }),
    };
  }
  if (!count) return { messages, count: 0 };
  if (!remaining) return { messages: copy, count: 0 };
  let bytes = Math.floor(cap / (fallback ? 2 : 1)) - Buffer.byteLength(JSON.stringify(copy));
  let kept = 0;
  for (let i = messages.length - 1; i >= 0 && remaining > 0 && bytes > 0; i--) {
    const message = messages[i]!;
    if (
      copy[i] === message ||
      (message.role !== 'user' && message.role !== 'toolResult') ||
      typeof message.content === 'string'
    )
      continue;
    let slots = limits?.maxPerMessage ?? Infinity;
    const content = (copy[i] as typeof message).content as (ImageContent | TextContent)[];
    for (let j = message.content.length - 1; j >= 0 && slots > 0 && remaining > 0; j--) {
      const image = message.content[j]!;
      if (image.type !== 'image') continue;
      const dimensions = imageDimensions(image.data);
      if (dimensions) {
        const short = Math.min(dimensions.width, dimensions.height);
        const long = Math.max(dimensions.width, dimensions.height);
        if (short < 8 || long > short * 200) {
          content[j] = {
            type: 'text',
            text:
              '[Image omitted due to unsupported dimensions: ' +
              dimensions.width +
              'x' +
              dimensions.height +
              ']',
          };
          continue;
        }
      }
      let candidate = image;
      const maxBytes = Math.min(
        limits?.resize?.maxBytes ?? Infinity,
        bytes - 128,
        fallback ? 512 * 1024 : Infinity,
      );
      if (maxBytes <= 0) break;
      if (
        fallback ||
        limits?.resize?.maxHeight ||
        limits?.resize?.maxWidth ||
        image.data.length > maxBytes
      ) {
        signal.throwIfAborted();
        const result = await resize(Buffer.from(image.data, 'base64'), image.mimeType, {
          ...limits?.resize,
          maxBytes,
        });
        signal.throwIfAborted();
        if (!result || result.data.length > maxBytes) continue;
        candidate = { type: 'image', data: result.data, mimeType: result.mimeType };
      }
      const size = candidate.data.length + Buffer.byteLength(candidate.mimeType) + 64;
      if (size > bytes) continue;
      content[j] = candidate;
      bytes -= size;
      remaining--;
      slots--;
      kept++;
    }
  }
  return { messages: copy, count: kept };
}
