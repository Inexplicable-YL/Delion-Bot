export type FileFormat =
  'markdown' | 'text' | 'pdf' | 'image' | 'docx' | 'xlsx' | 'pptx' | 'binary';

export const TEXT_EDIT_MAX_BYTES = 1024 * 1024;
export const TEXT_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
export const SNIFF_BYTES = 8000;

export const hiddenWorkspaceNames = new Set(['.git', '.svn', '.hg', '.DS_Store', 'Thumbs.db']);

const imageMime: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

const byExtension: Record<string, FileFormat> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
  ...Object.fromEntries(Object.keys(imageMime).map((ext) => [ext, 'image' as const])),
};

export function extensionOf(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function imageMimeOf(name: string): string | undefined {
  return imageMime[extensionOf(name)];
}

function ascii(bytes: Uint8Array, offset: number, text: string) {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index++)
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  return true;
}

const uint16 = (bytes: Uint8Array, offset: number) =>
  (bytes[offset] ?? 0) + ((bytes[offset + 1] ?? 0) << 8);
const uint32 = (bytes: Uint8Array, offset: number) =>
  (bytes[offset] ?? 0) +
  ((bytes[offset + 1] ?? 0) << 8) +
  ((bytes[offset + 2] ?? 0) << 16) +
  (bytes[offset + 3] ?? 0) * 0x1000000;

function isBmp(bytes: Uint8Array) {
  if (!ascii(bytes, 0, 'BM') || bytes.length < 26) return false;
  const declaredSize = uint32(bytes, 2);
  const pixelOffset = uint32(bytes, 10);
  const headerSize = uint32(bytes, 14);
  if (declaredSize !== 0 && declaredSize < 26) return false;
  if (pixelOffset < 14 + headerSize) return false;
  if (declaredSize !== 0 && pixelOffset >= declaredSize) return false;
  let planes: number;
  let bitsPerPixel: number;
  if (headerSize === 12) {
    planes = uint16(bytes, 22);
    bitsPerPixel = uint16(bytes, 24);
  } else if (headerSize >= 40 && headerSize <= 124) {
    if (bytes.length < 30) return false;
    planes = uint16(bytes, 26);
    bitsPerPixel = uint16(bytes, 28);
  } else return false;
  return planes === 1 && [1, 4, 8, 16, 24, 32].includes(bitsPerPixel);
}

export function imageMimeOfBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n\x1a\n'))
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (isBmp(bytes)) return 'image/bmp';
  return undefined;
}

export type OfficeZipKind = 'docx' | 'pptx' | 'xlsx';

export const officeZipMime: Record<OfficeZipKind, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function isHtmlFile(name: string): boolean {
  const extension = extensionOf(name);
  return extension === '.html' || extension === '.htm';
}

export function formatByName(name: string): FileFormat | null {
  return byExtension[extensionOf(name)] ?? null;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function isTextContent(head: Uint8Array, truncated = false): boolean {
  const window = head.subarray(0, SNIFF_BYTES);
  if (window.includes(0)) return false;
  let end = head.length;
  if (truncated) {
    let back = 0;
    while (back < 3 && end - back > 0 && (head[end - back - 1]! & 0xc0) === 0x80) back += 1;
    const lead = head[end - back - 1];
    if (lead !== undefined && lead >= 0xc0) end -= back + 1;
  }
  try {
    utf8.decode(head.subarray(0, end));
    return true;
  } catch {
    return false;
  }
}

export function fileFormatOf(name: string, head: Uint8Array, truncated = false): FileFormat {
  return formatByName(name) ?? (isTextContent(head, truncated) ? 'text' : 'binary');
}

export interface OfficeExportInfo {
  previewUrl: string;
  title: string;
  stale: boolean;
}

export interface DocumentContent {
  title: string;
  format: FileFormat | 'html';
  text?: string;
  readOnly?: boolean;
  truncated?: boolean;
  bytes?: Uint8Array;
  previewUrl?: string;
  mime?: string;
  url?: string;
  updatedAt?: string | null;
  revision?: string;
  office?: { export?: OfficeExportInfo };
}
