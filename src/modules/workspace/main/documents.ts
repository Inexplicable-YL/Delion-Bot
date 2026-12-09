import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostPorts } from '../../../core/ports';
import { LocalizedError } from '../../../core/errors';
import {
  decodeAssetPath,
  isChatUploadPath,
  isRelativeAssetPath,
  matchMarkdownImageRefs,
  type DocumentContent,
} from '../contract';
import { imageMimeOf, isHtmlFile, officeZipMime } from '../../../core/protocol/files';
import { localFileFormat, readLocalText, textRevision, writeLocalText } from './files';
import { availablePath } from './disk-name';
import { officeExportPreviewInfo, readOfficeExportLink } from './office-links';
import { entry, entryLocalPath } from './entry';
import { prepareStorage } from './storage';
import { userFileWrite } from './user-write';

const NOTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_READ_MAX_BYTES = 50 * 1024 * 1024;
const streamedFormats = new Set(['pdf', 'docx', 'xlsx', 'pptx']);

function assertEditable(path: string) {
  if (isChatUploadPath(hostPorts().paths.storage(), path)) throw new Error('会话附件为只读文件');
}

export function resolveWorkspaceAsset(id: string, ref: string): { path: string; mime: string } {
  const item = entry(id);
  if (item.kind !== 'file') throw new Error('此条目没有本地目录');
  const base = dirname(entryLocalPath(item));
  const path = join(base, ...ref.split('/'));
  const within = relative(base, path);
  if (!within || within.startsWith('..') || isAbsolute(within))
    throw new Error('资源路径超出文档目录');
  const mime = imageMimeOf(path);
  if (!mime) throw new Error('不支持的图片格式');
  if (!statSync(path).isFile()) throw new Error('图片文件不存在');
  return { path, mime };
}

export function saveNoteImage(id: string, name: string, bytes: Uint8Array): string {
  prepareStorage();
  const item = entry(id);
  const file = item.kind === 'file' ? entryLocalPath(item) : null;
  if (!file || localFileFormat(file) !== 'markdown')
    throw new Error('只有 Markdown 文件可以插入图片');
  assertEditable(file);
  const noteDir = dirname(file);
  if (bytes.byteLength > NOTE_IMAGE_MAX_BYTES) throw new Error('图片超过 20MB，无法保存');
  if (!imageMimeOf(name)) throw new Error('不支持的图片格式');
  const assets = join(noteDir, 'assets');
  mkdirSync(assets, { recursive: true });
  const path = availablePath(assets, name, false);
  userFileWrite([path], () => writeFileSync(path, bytes));
  return relative(noteDir, path).split(sep).join('/');
}

export function carryNoteAssets(fromFile: string, toFile: string, text: string): void {
  const fromDir = dirname(fromFile);
  const toDir = dirname(toFile);
  if (fromDir === toDir) return;
  const root = join(hostPorts().paths.storage(), 'workspace');
  const inside = (path: string) => {
    const within = relative(root, path);
    return !within.startsWith('..') && !isAbsolute(within);
  };
  for (const ref of matchMarkdownImageRefs(text)) {
    if (!isRelativeAssetPath(ref.path)) continue;
    const relativePath = decodeAssetPath(ref.path);
    const source = join(fromDir, ...relativePath.split('/'));
    if (!existsSync(source) || !statSync(source).isFile()) continue;
    if (!inside(source)) continue;
    const target = join(toDir, ...relativePath.split('/'));
    if (existsSync(target) || !inside(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    userFileWrite([target], () => copyFileSync(source, target, constants.COPYFILE_EXCL));
  }
}

export function workspacePreviewPath(id: string): string {
  prepareStorage();
  const item = entry(id);
  if (item.kind !== 'file') throw new Error('文档不是可预览文件');
  const path = entryLocalPath(item);
  if (!streamedFormats.has(localFileFormat(path))) throw new Error('文档不是可预览文件');
  return path;
}

export async function workspaceFilePath(id: string): Promise<string> {
  prepareStorage();
  const item = entry(id);
  if (item.kind !== 'file') throw new LocalizedError('The entry is not a file.', '条目不是文件');
  const path = entryLocalPath(item);
  if (!statSync(path).isFile()) throw new LocalizedError('The file does not exist.', '文件不存在');
  return path;
}

export async function readWorkspaceEntry(id: string): Promise<DocumentContent> {
  prepareStorage();
  const item = entry(id);
  if (item.kind !== 'file') throw new Error('请选择要打开的文档');
  const path = entryLocalPath(item);
  const format = localFileFormat(path);
  const stats = statSync(path);
  const version = `${stats.mtimeMs}-${stats.size}`;
  const mime = imageMimeOf(path);
  const svg = mime === 'image/svg+xml';
  if (format === 'markdown' || format === 'text' || svg) {
    const read = readLocalText(path, format === 'markdown' ? 'markdown' : 'text');
    if (read.kind === 'text') {
      const readOnly = read.readOnly || isChatUploadPath(hostPorts().paths.storage(), path);
      return {
        title: item.name,
        format: svg ? 'image' : isHtmlFile(path) ? 'html' : read.format,
        mime,
        text: read.text,
        bytes: svg && read.truncated ? readImage(path) : undefined,
        readOnly: readOnly || undefined,
        truncated: read.truncated || undefined,
        revision: read.readOnly ? version : textRevision(read.text),
      };
    }
    if (!svg) return { title: item.name, format: 'binary', revision: version };
  }
  if (format === 'binary') return { title: item.name, format, revision: version };
  if (streamedFormats.has(format)) {
    const previewUrl = `delion-resource://workspace/${encodeURIComponent(id)}?v=${version}`;
    if (format === 'pdf')
      return { title: item.name, format, previewUrl, mime: 'application/pdf', revision: version };
    const office = format as 'docx' | 'xlsx' | 'pptx';
    const link = office === 'pptx' ? readOfficeExportLink('workspace', id) : null;
    const exported = link ? officeExportPreviewInfo(link, version) : null;
    return {
      title: item.name,
      format,
      previewUrl,
      mime: officeZipMime[office],
      revision: version,
      office: exported ? { export: exported } : undefined,
    };
  }
  return {
    title: item.name,
    format,
    bytes: readImage(path),
    mime,
    revision: version,
  };
}

function readImage(path: string): Uint8Array {
  const fd = openSync(path, 'r');
  try {
    if (fstatSync(fd).size > IMAGE_READ_MAX_BYTES) throw new Error('图片较大，请在外部应用中打开');
    return new Uint8Array(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

export function saveWorkspaceNote(
  id: string,
  text: string,
  revision: string,
  undoRedo?: true,
): string {
  prepareStorage();
  const item = entry(id);
  if (item.kind !== 'file') throw new Error('只有文本文件可以编辑');
  const path = entryLocalPath(item);
  assertEditable(path);
  const format = localFileFormat(path);
  if (
    format !== 'markdown' &&
    format !== 'text' &&
    !(imageMimeOf(path) === 'image/svg+xml' && readLocalText(path, 'text').kind === 'text')
  )
    throw new Error('只有文本文件可以编辑');
  const next = userFileWrite(
    [path],
    () => writeLocalText(path, text, revision),
    undoRedo ? 'undo-redo' : undefined,
  );
  if (!isAbsolute(id))
    hostPorts()
      .database()
      .prepare('UPDATE workspace_entries SET updated_at=? WHERE id=?')
      .run(new Date().toISOString(), id);
  return next;
}
