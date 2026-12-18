import type { ImageContent } from '@earendil-works/pi-ai';

const maxHeaderCharacters = 128 * 1024;
const patchSize = 28;
const maxEdge = 2576;
const maxTokens = 4784;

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

export function imageDimensions(data: string) {
  const bytes = Buffer.from(data.slice(0, 40), 'base64');
  if (bytes.length < 10) return;
  if (bytes.readUInt16BE(0) === 0xffd8)
    return jpegDimensions(Buffer.from(data.slice(0, maxHeaderCharacters), 'base64'));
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

export function imageTokens(image: ImageContent) {
  const size = imageDimensions(image.data);
  if (!size || !size.width || !size.height) return;
  const scale = Math.min(1, maxEdge / Math.max(size.width, size.height));
  const columns = Math.ceil((size.width * scale) / patchSize);
  const rows = Math.ceil((size.height * scale) / patchSize);
  return Math.min(maxTokens, columns * rows);
}
