import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CHAT_IMAGE_MAX_BYTES,
  CHAT_DOCUMENT_MAX_BYTES,
  CHAT_TEXT_ATTACHMENT_MAX_BYTES,
  chatFileKind,
} from '../../protocol/chat-input';
import type { ChatMediaView } from '../../protocol/agent';
import { readyDocumentReader } from '../../capabilities/documents';
import { readDisabledSkills } from '../../capabilities/skills';
import { hostPorts } from '../../ports';

const attachments = new Map<string, { name: string } & ({ bytes: Buffer } | { path: string })>();

function assertDocumentSkill(): void {
  if (readDisabledSkills().has(readyDocumentReader().skill))
    throw new Error('请先在设置 › 技能 启用文档读取');
}

function mediaDir(): string {
  const dir = join(hostPorts().paths.userData(), 'chat-media');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function safeExtension(name: string): string {
  return (/\.[A-Za-z0-9]+$/.exec(name)?.[0] ?? '').toLowerCase();
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

export function stageChatMedia(name: string, bytes: Buffer): ChatMediaView {
  const kind = chatFileKind(name, bytes);
  if (kind === 'document') {
    assertDocumentSkill();
    if (bytes.length > CHAT_DOCUMENT_MAX_BYTES) throw new Error('文档附件超过 128 MiB 上限');
    const id = randomUUID();
    const path = join(mediaDir(), id + safeExtension(name));
    writeFileSync(path, bytes);
    attachments.set(id, { name, path });
    return { id, name, size: bytes.length, kind: 'attachment', previewUrl: null };
  }
  if (kind === 'image') {
    if (bytes.length > CHAT_IMAGE_MAX_BYTES) throw new Error('图片超过 5 MB 上限');
    const id = randomUUID();
    writeFileSync(join(mediaDir(), id + safeExtension(name)), bytes);
    return {
      id,
      name,
      size: bytes.length,
      kind: 'image',
      previewUrl: hostPorts().imageCodec.preview(bytes)?.url ?? null,
    };
  }
  if (bytes.length > CHAT_TEXT_ATTACHMENT_MAX_BYTES) throw new Error('文本附件超过 1 MB 上限');
  const id = randomUUID();
  attachments.set(id, { name, bytes });
  return { id, name, size: bytes.length, kind: 'attachment', previewUrl: null };
}

export function chatMediaPath(id: string): string | undefined {
  if (!isUuid(id)) return;
  const directory = mediaDir();
  const file = readdirSync(directory, { withFileTypes: true }).find(
    (entry) => entry.isFile() && (entry.name === id || entry.name.startsWith(id + '.')),
  );
  return file && join(directory, file.name);
}

export function readChatMediaBytes(id: string): Buffer {
  if (!isUuid(id)) throw new Error('文件引用无效');
  const attachment = attachments.get(id);
  if (attachment) return 'bytes' in attachment ? attachment.bytes : readFileSync(attachment.path);
  const path = chatMediaPath(id);
  if (path) return readFileSync(path);
  throw new Error('文件不存在或已过期，请重新添加');
}

export function readChatAttachment(id: string) {
  const attachment = attachments.get(id);
  if (!attachment) throw new Error('附件不存在或已发送，请重新添加');
  if ('path' in attachment) assertDocumentSkill();
  return attachment;
}

export function chatAttachmentView(id: string): ChatMediaView {
  const attachment = readChatAttachment(id);
  const size = 'bytes' in attachment ? attachment.bytes.length : statSync(attachment.path).size;
  return { id, name: attachment.name, size, kind: 'attachment', previewUrl: null };
}

export function readChatMediaPreview(id: string): string | null {
  if (!isUuid(id)) return null;
  for (const file of readdirSync(mediaDir())) {
    if (!file.startsWith(id)) continue;
    return hostPorts().imageCodec.preview(join(mediaDir(), file))?.url ?? null;
  }
  return null;
}

export function releaseChatMedia(ids: readonly string[]): void {
  for (const id of ids) {
    if (!isUuid(id)) continue;
    attachments.delete(id);
    for (const file of readdirSync(mediaDir())) {
      if (file.startsWith(id)) rmSync(join(mediaDir(), file));
    }
  }
}

export function releaseChatAttachments(ids: readonly string[]): void {
  for (const id of ids) attachments.delete(id);
}

export function gcChatMedia(): void {
  const referenced = new Set<string>();
  const references = (text: string) =>
    text.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g);
  const rows = hostPorts()
    .database()
    .prepare("SELECT file FROM sessions WHERE file != ''")
    .all() as {
    file: string;
  }[];
  for (const { file } of rows) {
    if (!existsSync(file)) continue;
    for (const [id] of references(readFileSync(file, 'utf8'))) referenced.add(id);
  }
  const pending = hostPorts().database().prepare('SELECT payload FROM agent_inputs').all() as {
    payload: string;
  }[];
  for (const { payload } of pending) for (const [id] of references(payload)) referenced.add(id);
  for (const file of readdirSync(mediaDir())) {
    const id = file.slice(0, 36);
    if (!isUuid(id) || referenced.has(id)) continue;
    rmSync(join(mediaDir(), file));
  }
}
