import type { ImageContent } from '@earendil-works/pi-ai';
import { extname } from 'node:path';
import { CHAT_IMAGE_MAX_BYTES, INLINE_IMAGE_MAX } from '../../../protocol/chat-input';
import { t as i18nT } from '../../../protocol/i18n';
import { inputFile } from './input-file';
const extensions = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);
interface ImageReference {
  id: string;
  name: string;
}
interface StoredImage {
  mimeType: string;
  bytes: Buffer;
  encoded?: string;
}
export function imageContentType(data: Buffer) {
  if (
    data.length >= 8 &&
    data.readUInt32BE(0) === 0x89504e47 &&
    data.readUInt32BE(4) === 0x0d0a1a0a
  )
    return 'image/png';
  if (data.length >= 3 && data.readUInt16BE(0) === 0xffd8 && data[2] === 255) return 'image/jpeg';
  const prefix = data.toString('latin1', 0, 6);
  if (prefix === 'GIF89a' || prefix === 'GIF87a') return 'image/gif';
  if (prefix.startsWith('RIFF') && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}
export class InlineImages {
  private readonly loaded = new Map<string, StoredImage>();
  private readonly ordered: ImageReference[] = [];
  private bytes = 0;
  constructor(private readonly locate: (id: string) => string | undefined) {}
  private load(id: string) {
    const known = this.loaded.get(id);
    if (known) return known;
    const path = this.locate(id);
    if (!path) throw new Error(i18nT('core.the_file_does_not'));
    const declared = extensions.get(extname(path).toLowerCase());
    if (!declared) throw new Error(i18nT('core.invalid_file_reference'));
    const file = inputFile(path, CHAT_IMAGE_MAX_BYTES);
    const bytes = file.read();
    const mimeType = imageContentType(bytes) ?? declared;
    const image: StoredImage = { bytes, mimeType };
    this.loaded.set(id, image);
    return image;
  }
  prepare(references: readonly ImageReference[]) {
    if (references.length + this.ordered.length > INLINE_IMAGE_MAX)
      throw new Error(i18nT('core.invalid_file_reference'));
    const content: ImageContent[] = [];
    for (const { id, name } of references) {
      const item = this.load(id);
      item.encoded ??= item.bytes.toString('base64');
      content.push({ type: 'image', mimeType: item.mimeType, data: item.encoded });
      this.ordered.push({ id, name });
      this.bytes += item.bytes.length;
    }
    return content;
  }
  originalFiles(save: (name: string, bytes: Buffer) => void) {
    const saved = new Map<string, Set<string>>();
    for (const { id, name } of this.ordered) {
      const aliases = saved.get(id) ?? new Set<string>();
      if (aliases.has(name)) continue;
      const item = this.loaded.get(id);
      if (!item) throw new Error(i18nT('core.invalid_file_reference'));
      save(name, item.bytes);
      aliases.add(name);
      saved.set(id, aliases);
    }
  }
  get facts() {
    return {
      imageCount: this.ordered.length,
      uniqueImages: this.loaded.size,
      imageBytes: this.bytes,
    };
  }
}
