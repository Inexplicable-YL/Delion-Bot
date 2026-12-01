import { fileTypeFromFile } from 'file-type';
import type { OfficeZipKind } from '../../../core/protocol/files';

export async function classifyOfficeFile(path: string): Promise<OfficeZipKind | null> {
  const kind = await fileTypeFromFile(path).catch(() => undefined);
  return kind?.ext === 'docx' || kind?.ext === 'pptx' || kind?.ext === 'xlsx' ? kind.ext : null;
}
