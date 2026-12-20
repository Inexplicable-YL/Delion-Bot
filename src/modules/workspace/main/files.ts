import { t as i18nT } from '../../../core/protocol/i18n';
import {
  closeSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import {
  SNIFF_BYTES,
  TEXT_EDIT_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  fileFormatOf,
  formatByName,
  isTextContent,
  type FileFormat,
} from '../../../core/protocol/files';

export const textRevision = (text: string) => createHash('sha256').update(text).digest('hex');

function withLocalFile<T>(
  path: string,
  mode: 'r' | 'r+',
  action: (fd: number, size: number) => T,
): T {
  const fd = openSync(path, mode);
  try {
    return action(fd, fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
}

function readHead(fd: number, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  const read = readSync(fd, buffer, 0, size, 0);
  return buffer.subarray(0, read);
}

export function localFileFormat(path: string): FileFormat {
  const named = formatByName(path);
  if (named) return named;
  return withLocalFile(path, 'r', (fd, size) =>
    fileFormatOf(path, readHead(fd, Math.min(size, SNIFF_BYTES)), size > SNIFF_BYTES),
  );
}

export type LocalText =
  | {
      kind: 'text';
      format: 'markdown' | 'text';
      text: string;
      readOnly: boolean;
      truncated: boolean;
    }
  | { kind: 'binary' };

export function readLocalText(path: string, format: 'markdown' | 'text'): LocalText {
  return withLocalFile(path, 'r', (fd, size) => {
    if (size > TEXT_PREVIEW_MAX_BYTES) return { kind: 'binary' };
    const truncated = size > TEXT_EDIT_MAX_BYTES;
    const bytes = truncated ? readHead(fd, TEXT_EDIT_MAX_BYTES) : readFileSync(fd);
    if (!isTextContent(bytes, truncated)) return { kind: 'binary' };
    let text = bytes.toString('utf8');
    if (truncated) text = text.replace(/\uFFFD+$/, '');
    return { kind: 'text', format, text, readOnly: truncated, truncated };
  });
}

export function writeLocalText(path: string, text: string, revision: string): string {
  return withLocalFile(path, 'r+', (fd, size) => {
    if (size > TEXT_EDIT_MAX_BYTES) throw new Error(i18nT('workspace.file_exceeds_1_mb'));
    const disk = readHead(fd, size);
    if (disk.length !== size || textRevision(disk.toString('utf8')) !== revision)
      throw new Error(i18nT('workspace.the_file_has_been'));
    ftruncateSync(fd);
    writeFileSync(fd, text);
    return textRevision(text);
  });
}
