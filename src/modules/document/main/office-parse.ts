import { openAsBlob } from 'node:fs';
import { fileTypeFromBlob } from 'file-type';
import type { OfficeZipKind } from '../../../core/protocol/files';

export async function classifyOfficeFile(path: string): Promise<OfficeZipKind | null> {
  const kind = await openAsBlob(path)
    .then(fileTypeFromBlob)
    .catch(() => undefined);
  return kind?.ext === 'docx' || kind?.ext === 'pptx' || kind?.ext === 'xlsx' ? kind.ext : null;
}
