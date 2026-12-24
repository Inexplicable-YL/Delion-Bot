import type { ImageContent } from '@earendil-works/pi-ai';

const maxHeaderCharacters = 128 * 1024;
const patchSize = 28;
const maxEdge = 2576;
const maxTokens = 4784;
const minimaxMFactor = 28;
const minimaxMMinShortSide = 112;
const minimaxMLongSide = 2016;

export interface ImageTokenLimits {
  maxWidth?: number;
  maxHeight?: number;
}

export interface ImagePricingModel {
  id?: string;
  name?: string;
  provider?: string;
}

function jpegDimensions(bytes: Buffer) {
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (!marker || marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if (length < 2) return;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8 || offset + 7 > bytes.length) return;
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
}

function otherImageDimensions(bytes: Buffer) {
  const signature = bytes.toString('latin1', 0, 6);
  if (signature === 'GIF87a' || signature === 'GIF89a')
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  if (bytes.length < 24) return;
  if (
    bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' &&
    bytes.toString('latin1', 12, 16) === 'IHDR'
  )
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP')
    return;
  const format = bytes.toString('latin1', 12, 16);
  if (format === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
    const packed = bytes.readUInt32LE(21);
    return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
  }
  if (bytes.length < 30) return;
  if (format === 'VP8X')
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (format === 'VP8 ' && bytes.readUIntBE(23, 3) === 0x9d012a)
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}

export function imageDimensionsFromBytes(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.length < 10) return;
  if (buffer.readUInt16BE(0) === 0xffd8) return jpegDimensions(buffer);
  return otherImageDimensions(buffer);
}

export function imageDimensions(data: string) {
  const bytes = Buffer.from(data.slice(0, 40), 'base64');
  if (bytes.length < 10) return;
  if (bytes.readUInt16BE(0) === 0xffd8)
    return jpegDimensions(Buffer.from(data.slice(0, maxHeaderCharacters), 'base64'));
  return otherImageDimensions(bytes);
}

function visualTokens(width: number, height: number) {
  return Math.ceil(width / patchSize) * Math.ceil(height / patchSize);
}

function boundedVisualTokens(width: number, height: number) {
  if (visualTokens(width, height) <= maxTokens) return visualTokens(width, height);
  const longerEdge = Math.max(width, height);
  let low = 1;
  let high = longerEdge;
  let bestWidth = 1;
  let bestHeight = 1;
  while (low <= high) {
    const edge = Math.floor((low + high) / 2);
    const scale = edge / longerEdge;
    const scaledWidth = Math.max(1, Math.floor(width * scale));
    const scaledHeight = Math.max(1, Math.floor(height * scale));
    if (visualTokens(scaledWidth, scaledHeight) <= maxTokens) {
      bestWidth = scaledWidth;
      bestHeight = scaledHeight;
      low = edge + 1;
    } else high = edge - 1;
  }
  return visualTokens(bestWidth, bestHeight);
}

function resizedDimensions(width: number, height: number, limits?: ImageTokenLimits) {
  let targetWidth = width;
  let targetHeight = height;
  if (limits?.maxWidth && targetWidth > limits.maxWidth) {
    targetHeight = Math.round((targetHeight * limits.maxWidth) / targetWidth);
    targetWidth = limits.maxWidth;
  }
  if (limits?.maxHeight && targetHeight > limits.maxHeight) {
    targetWidth = Math.round((targetWidth * limits.maxHeight) / targetHeight);
    targetHeight = limits.maxHeight;
  }
  return { width: Math.max(1, targetWidth), height: Math.max(1, targetHeight) };
}

function isMinimaxM(model: ImagePricingModel | undefined) {
  const pattern = /^minimax-m(?:\b|[\d.-])/i;
  return pattern.test(model?.id?.trim() ?? '') || pattern.test(model?.name?.trim() ?? '');
}

function minimaxMTokens(width: number, height: number) {
  const longer = Math.max(width, height);
  const shorter = Math.min(width, height);
  const scale =
    longer > minimaxMLongSide
      ? minimaxMLongSide / longer
      : shorter < minimaxMMinShortSide
        ? minimaxMMinShortSide / shorter
        : 1;
  const patches = (edge: number) => Math.ceil((edge * scale) / minimaxMFactor - 1e-9);
  return patches(width) * patches(height);
}

export function imageTokens(
  image: ImageContent,
  limits?: ImageTokenLimits,
  model?: ImagePricingModel,
) {
  const size = imageDimensions(image.data);
  if (isMinimaxM(model)) {
    if (!size || !size.width || !size.height)
      return minimaxMTokens(minimaxMLongSide, minimaxMLongSide);
    return minimaxMTokens(size.width, size.height);
  }
  if (!size || !size.width || !size.height) return;
  const resized = resizedDimensions(size.width, size.height, limits);
  const scale = Math.min(1, maxEdge / Math.max(resized.width, resized.height));
  const width = Math.max(1, Math.floor(resized.width * scale));
  const height = Math.max(1, Math.floor(resized.height * scale));
  return boundedVisualTokens(width, height);
}
