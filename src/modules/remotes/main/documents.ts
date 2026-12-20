import { t as i18nT } from '../../../core/protocol/i18n';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { DocumentContent } from '../../../core/protocol/files';
import {
  TEXT_EDIT_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  formatByName,
  imageMimeOf,
  isHtmlFile,
  isTextContent,
} from '../../../core/protocol/files';
import { readRemoteRange, statRemoteFile } from '../../../core/remote/operations';
import { helperSession } from '../../../core/remote/helper';
import type { RemoteTarget } from '../../../core/remote/transport';

const IMAGE_LIMIT = 32 * 1024 * 1024;
const textRevision = (text: string) => createHash('sha256').update(text).digest('hex');

function remoteDocumentTitle(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function remotePreviewUrl(projectId: string, path: string, revision: string): string {
  const query = `path=${encodeURIComponent(path)}&v=${encodeURIComponent(revision)}`;
  return `nisyro-resource://remote/${encodeURIComponent(projectId)}?${query}`;
}

export function remoteDocumentMime(path: string): string {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  const image = imageMimeOf(path);
  if (image) return image;
  if (formatByName(path) === 'docx')
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (formatByName(path) === 'xlsx')
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (formatByName(path) === 'pptx')
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  return 'application/octet-stream';
}

export async function readRemoteDocument(
  projectId: string,
  target: RemoteTarget,
  path: string,
): Promise<DocumentContent> {
  const title = remoteDocumentTitle(path);
  const entry = await statRemoteFile(target, path);
  const size = entry.size ?? 0;
  const revision = `${entry.modifiedAt ?? 0}-${size}`;
  const format = formatByName(path);
  const mime = imageMimeOf(path);
  const svg = mime === 'image/svg+xml';
  if (format === 'pdf' || format === 'docx' || format === 'xlsx' || format === 'pptx')
    return {
      title,
      format,
      previewUrl: remotePreviewUrl(projectId, path, revision),
      mime: remoteDocumentMime(path),
      revision,
    };
  if (format === 'image' && size > IMAGE_LIMIT)
    throw new Error(
      i18nT('remotes.image_mb_exceeds_in', {
        value0: Math.round(size / 1024 / 1024),
        value1: IMAGE_LIMIT / 1024 / 1024,
      }),
    );
  if (size > TEXT_PREVIEW_MAX_BYTES) return { title, format: 'binary', revision };
  const truncated = size > TEXT_EDIT_MAX_BYTES;
  const bytes = await readRemoteRange(
    target,
    path,
    0,
    mime ? size : Math.min(size, TEXT_EDIT_MAX_BYTES),
  );
  const source = bytes.subarray(0, TEXT_EDIT_MAX_BYTES);
  if (mime && (!svg || !isTextContent(source, truncated)))
    return { title, format: 'image', bytes: new Uint8Array(bytes), mime, revision };
  if (!mime && !isTextContent(source, truncated)) return { title, format: 'binary', revision };
  const text = truncated
    ? source.toString('utf8').replace(/\uFFFD+$/, '')
    : source.toString('utf8');
  return {
    title,
    format: svg ? 'image' : isHtmlFile(path) ? 'html' : format === 'markdown' ? 'markdown' : 'text',
    mime,
    bytes: svg && truncated ? new Uint8Array(bytes) : undefined,
    text,
    readOnly: truncated || undefined,
    truncated: truncated || undefined,
    revision: truncated ? revision : textRevision(text),
  };
}

export async function saveRemoteDocument(
  projectId: string,
  target: RemoteTarget,
  root: string,
  path: string,
  text: string,
  revision: string,
): Promise<string> {
  const current = await readRemoteDocument(projectId, target, path);
  if (current.text === undefined || current.readOnly)
    throw new Error(i18nT('remotes.only_editable_text_files'));
  if (current.revision !== revision) throw new Error(i18nT('remotes.the_file_has_been'));
  const result = await helperSession(target).scopedFile(
    root,
    {
      action: 'write',
      path: posix.relative(root, path),
      content: text,
      writable: true,
    },
    new AbortController().signal,
  );
  if (result.error) throw new Error(result.error);
  return textRevision(text);
}
