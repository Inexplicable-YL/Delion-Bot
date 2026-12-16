import type { Api, Model, Message, ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';

export async function requestMedia(
  messages: Message[],
  model: Model<Api>,
  resize: typeof resizeImage,
  signal: AbortSignal,
  fallback = false,
) {
  const limits = model.inputLimits?.images;
  let remaining = model.input.includes('image') ? (limits?.maxPerRequest ?? Infinity) : 0;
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
