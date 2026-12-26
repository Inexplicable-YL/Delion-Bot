import {
  isLLMImageLimitMessage,
  isLLMMediaContentRejectionMessage,
} from '../turn/provider/llm-error-classifier';
import { RequestImageCache } from './request-image-cache';
import { mediaOmissionBytes, planRequestMedia, type MediaRetry } from './request-media-plan';
import type { Api, Model, Message } from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';

export type { MediaRetry } from './request-media-plan';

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
  if (isLLMImageLimitMessage(message)) return 'reduce';
  if (isLLMMediaContentRejectionMessage(message)) return 'omit';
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
  const plan = planRequestMedia(messages, model, fallback);
  const { projected, groups, total, invalid, resize: limitResize } = plan;
  let { remaining, bytes } = plan;
  const stats = {
    total,
    invalid,
    resized: 0,
    omitted: total,
    deferred: 0,
    failed: 0,
    overBudget: 0,
  };
  if (!total) return { messages, count: 0, stats };
  if (!remaining) return { messages: projected, count: 0, stats };
  let count = 0;
  for (const { content, candidates } of groups) {
    if (!remaining || bytes <= 0) break;
    let slots = plan.maxPerMessage;
    for (const { blockIndex, image } of candidates) {
      if (!slots || !remaining || bytes <= 0) break;
      const maxBytes = Math.min(
        limitResize?.maxBytes ?? Infinity,
        bytes,
        fallback
          ? Math.min(512 * 1024, Math.floor(image.data.length * 0.75))
          : image.data.length + 1,
      );
      if (maxBytes <= 0) {
        stats.overBudget++;
        continue;
      }
      const needsResize =
        fallback || limitResize?.maxHeight || limitResize?.maxWidth || image.data.length > maxBytes;
      const deferredBefore = cache.deferredCount;
      const candidate = needsResize
        ? await cache.resize(image, { ...limitResize, maxBytes }, resize, signal)
        : image;
      stats.deferred += cache.deferredCount - deferredBefore;
      signal.throwIfAborted();
      if (!candidate) {
        if (cache.deferredCount === deferredBefore) stats.failed++;
        continue;
      }
      const size =
        candidate.data.length +
        Buffer.byteLength(JSON.stringify({ ...candidate, data: '' })) -
        mediaOmissionBytes;
      if (size > bytes) {
        stats.overBudget++;
        continue;
      }
      content[blockIndex] = candidate;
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
