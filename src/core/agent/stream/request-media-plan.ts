import type { Api, ImageContent, Message, Model, TextContent } from '@earendil-works/pi-ai';
import { imageDimensions } from '../context/image-tokens';

const defaultImageCount = 20;
const fallbackImageCount = 4;
const defaultRequestBytes = 16 * 1024 * 1024;

export type MediaRetry = 'reduce' | 'omit';

export const mediaOmission: TextContent = {
  type: 'text',
  text: '[Image omitted due to model request limits]',
};
export const mediaOmissionBytes = Buffer.byteLength(JSON.stringify(mediaOmission));

export interface MediaCandidate {
  blockIndex: number;
  image: ImageContent;
}

export interface MediaGroup {
  content: (ImageContent | TextContent)[];
  candidates: MediaCandidate[];
}

export interface MediaPlan {
  projected: Message[];
  groups: MediaGroup[];
  total: number;
  invalid: number;
  remaining: number;
  bytes: number;
  maxPerMessage: number;
  resize: NonNullable<NonNullable<Model<Api>['inputLimits']>['images']>['resize'];
}

function unsupportedImage(width: number, height: number): TextContent {
  return {
    type: 'text',
    text: `[Image omitted due to unsupported dimensions: ${width}x${height}]`,
  };
}

export function planRequestMedia(
  messages: Message[],
  model: Model<Api>,
  fallback?: MediaRetry,
): MediaPlan {
  const projected = messages.slice();
  const groups: MediaGroup[] = [];
  const latestUser = messages.findLastIndex((message) => message.role === 'user');
  let current: MediaGroup | undefined;
  let total = 0;
  let invalid = 0;
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const message = messages[messageIndex]!;
    if (
      (message.role !== 'user' && message.role !== 'toolResult') ||
      typeof message.content === 'string'
    )
      continue;
    if (!message.content.some((block) => block.type === 'image')) continue;
    const content = message.content.slice();
    const group: MediaGroup = { content, candidates: [] };
    projected[messageIndex] = { ...message, content };
    for (let blockIndex = content.length - 1; blockIndex >= 0; blockIndex--) {
      const image = content[blockIndex]!;
      if (image.type !== 'image') continue;
      total++;
      const dimensions = imageDimensions(image.data);
      if (dimensions) {
        const short = Math.min(dimensions.width, dimensions.height);
        if (short < 8 || Math.max(dimensions.width, dimensions.height) > short * 200) {
          content[blockIndex] = unsupportedImage(dimensions.width, dimensions.height);
          invalid++;
          continue;
        }
      }
      content[blockIndex] = mediaOmission;
      group.candidates.push({ blockIndex, image });
    }
    if (!group.candidates.length) continue;
    if (messageIndex === latestUser) current = group;
    else groups.push(group);
  }
  if (current) groups.unshift(current);
  const limits = model.inputLimits?.images;
  const capacity = limits?.maxPerRequest ?? defaultImageCount;
  const remaining =
    !model.input.includes('image') || fallback === 'omit'
      ? 0
      : fallback === 'reduce'
        ? Math.min(capacity, fallbackImageCount)
        : capacity;
  const requestBytes = model.inputLimits?.maxRequestBytes ?? defaultRequestBytes;
  const bytes =
    Math.floor(requestBytes / (fallback ? 2 : 1)) - Buffer.byteLength(JSON.stringify(projected));
  return {
    projected,
    groups,
    total,
    invalid,
    remaining,
    bytes,
    maxPerMessage: limits?.maxPerMessage ?? Number.POSITIVE_INFINITY,
    resize: limits?.resize,
  };
}
