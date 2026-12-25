import { archivedText } from '../turn/assembly/input/sections';
import { t as i18nT } from '../../protocol/i18n';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ImageContent } from '@earendil-works/pi-ai';
import { ZipFile } from 'yazl';
import { extensionOf } from '../../protocol/files';
import { chatMediaPath } from '../files/media';
import { sessionExportBranch } from './commands';
import { splitMeta, textOf } from './projection';
import {
  CHANGE_REQUESTS_HEADER,
  COMMENTS_HEADER,
  DOCUMENT_ATTACHMENT,
  sourcesBlock,
  TEXT_ATTACHMENT_END,
  textAttachmentStart,
  uploadsBlock,
} from './prompt';
import { chatReferencePath } from './files';
import { row, type SessionRow } from './store';
import { hostPorts, type ClientHandle } from '../../ports';

const imageExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const documentPrefixes = [DOCUMENT_ATTACHMENT, '用户上传了文档附件：'];
const commentPrefixes = [
  COMMENTS_HEADER,
  CHANGE_REQUESTS_HEADER,
  '用户选中了你之前回复中的片段并留下评论',
];

function inlineTextEnd(embedded: string, start: number, nextName?: string) {
  for (
    let end = embedded.indexOf(TEXT_ATTACHMENT_END, start);
    end !== -1;
    end = embedded.indexOf(TEXT_ATTACHMENT_END, end + TEXT_ATTACHMENT_END.length)
  ) {
    const next = end + TEXT_ATTACHMENT_END.length;
    if (nextName === undefined) {
      if (
        next === embedded.length ||
        commentPrefixes.some((prefix) => embedded.startsWith(prefix, next))
      )
        return end;
    } else if (
      embedded.startsWith(textAttachmentStart(nextName), next) ||
      documentPrefixes.some((prefix) => embedded.startsWith(prefix, next))
    ) {
      return end;
    }
  }
  return -1;
}

function safeName(name: string) {
  return Array.from(name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_'))
    .slice(0, 60)
    .join('')
    .replace(/[. ]+$/g, '');
}

function safeArchiveName(name: string) {
  const extension = extensionOf(name);
  const suffix = /^\.[a-z0-9]{1,12}$/.test(extension) ? name.slice(-extension.length) : '';
  return (safeName(name.slice(0, name.length - suffix.length)) || i18nT('core.file')) + suffix;
}

export async function exportSession(id: string, owner: ClientHandle | null) {
  const session = row(id);
  const filePath = await hostPorts().desktop.pickSavePath(owner, {
    title: i18nT('core.export_chat'),
    defaultPath: 'Nisyro - ' + (safeName(session.title) || i18nT('core.session')) + '.zip',
    extension: 'zip',
  });
  if (!filePath) return { saved: false, missing: [] };
  if (!filePath.toLowerCase().endsWith('.zip'))
    throw new Error(i18nT('core.please_select_the_zip'));

  const branch = await sessionExportBranch(id);
  if (!branch.some((entry) => entry.type === 'message'))
    throw new Error(i18nT('core.there_are_no_exportable'));
  const staging = await mkdtemp(join(dirname(filePath), '.nisyro-export-'));
  const temporaryZip = join(staging, 'session.zip');
  try {
    const missing = await writeSessionArchive(temporaryZip, session, branch);
    await rename(temporaryZip, filePath);
    return { saved: true, missing };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function writeSessionArchive(
  path: string,
  session: SessionRow,
  branch: Awaited<ReturnType<typeof sessionExportBranch>>,
) {
  const missing: string[] = [];
  const zip = new ZipFile();
  const records: unknown[] = [{ type: 'session', version: 1, title: session.title }];
  let fileNumber = 0;
  let imageNumber = 0;
  const addImage = (image: ImageContent, name?: string) => {
    const extension = imageExtensions[image.mimeType] ?? 'bin';
    const path = 'media/' + ++imageNumber + '.' + extension;
    zip.addReadStreamLazy(path, { compress: false }, (open) =>
      open(null, Readable.from(Buffer.from(image.data, 'base64'))),
    );
    return { path, name, mimeType: image.mimeType };
  };

  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const message = entry.message;
    const { timestamp } = message;
    if (message.role === 'user') {
      const { meta, text, rest = '' } = splitMeta(textOf(message.content));
      const images = (typeof message.content === 'string' ? [] : message.content)
        .filter((block) => block.type === 'image')
        .map((image, index) => addImage(image, meta.images?.[index]?.name));
      const keys = meta.sources?.map(({ key }) => key) ?? [];
      const sourcePrefix = keys.length
        ? [
            sourcesBlock(keys),
            i18nT('core.these_files_are_referenced', {
              value0: keys.map((key) => `- ${key}`).join('\n'),
            }),
          ].find((prefix) => rest.startsWith(prefix))
        : undefined;
      let embedded = rest.slice(sourcePrefix?.length ?? 0, rest.length - text.length);
      const attachments = meta.attachments ?? [];
      const uploaded = attachments.flatMap(({ path }) => (path ? [path] : []));
      if (uploaded.length && embedded.startsWith(uploadsBlock(uploaded)))
        embedded = embedded.slice(uploadsBlock(uploaded).length);
      const frames = archivedText(meta, rest);
      const files = attachments.map(({ id, name, path: uploadPath }, index) => {
        const path = 'files/' + ++fileNumber + '-' + safeArchiveName(name);
        const textFrame = frames.get(index);
        if (textFrame !== undefined) {
          zip.addBuffer(Buffer.from(textFrame), path);
          return { name, path };
        }
        const upload = uploadPath && (chatReferencePath(session, uploadPath) ?? uploadPath);
        const source = upload && existsSync(upload) ? upload : id && chatMediaPath(id);
        const start = textAttachmentStart(name);
        if (!attachments[index]?.frame && embedded.startsWith(start)) {
          const end = inlineTextEnd(embedded, start.length, attachments[index + 1]?.name);
          if (end !== -1) {
            zip.addBuffer(Buffer.from(embedded.slice(start.length, end)), path);
            embedded = embedded.slice(end + TEXT_ATTACHMENT_END.length);
            return { name, path };
          }
        }
        if (documentPrefixes.some((prefix) => embedded.startsWith(prefix)))
          embedded = embedded.slice(embedded.indexOf('\n') + 1);
        if (source) {
          zip.addFile(source, path);
          return { name, path };
        }
        missing.push(name);
        return { name, path: null };
      });
      records.push({
        type: 'user',
        timestamp,
        turnId: meta.turnId,
        text,
        tokens: meta.tokens,
        images,
        files,
        comments: meta.comments,
        sources: meta.sources,
      });
    } else if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'text' && block.text)
          records.push({ type: 'assistant', timestamp, text: block.text });
        if (block.type === 'toolCall')
          records.push({
            type: 'tool_call',
            timestamp,
            id: block.id,
            name: block.name,
            arguments: block.name === 'run_code' ? { code: '[redacted]' } : {},
          });
      }
    } else if (message.role === 'toolResult') {
      records.push({
        type: 'tool_result',
        timestamp,
        callId: message.toolCallId,
        name: message.toolName,
        isError: message.isError,
        text: '[redacted]',
        images: [],
      });
    }
  }

  zip.addBuffer(
    Buffer.from(records.map((record) => JSON.stringify(record)).join('\n') + '\n'),
    'session.jsonl',
  );
  const output = createWriteStream(path, { flags: 'wx' });
  zip.on('error', (error) => output.destroy(error));
  const written = pipeline(zip.outputStream, output);
  zip.end();
  await written;
  return missing;
}
