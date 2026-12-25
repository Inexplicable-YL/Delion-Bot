import { channel } from 'node:diagnostics_channel';
import {
  CHAT_ATTACHMENT_MAX,
  CHAT_DOCUMENT_MAX_BYTES,
  CHAT_TEXT_ATTACHMENT_MAX_BYTES,
} from '../../../protocol/chat-input';
import { t as i18nT } from '../../../protocol/i18n';
import { inputFile } from './input-file';
import { InlineImages } from './inline-image';
import { permissionGates } from '../../permissions/policy';
import type { ExecutionMode } from '../../sandbox/mode';
export type StagedAttachment = { name: string } & ({ bytes: Buffer } | { path: string });
interface AttachmentSource {
  attachment: (id: string) => StagedAttachment;
  image: (id: string) => string | undefined;
}
interface InputPolicy {
  mode: ExecutionMode;
  remote: boolean;
  ordinary: boolean;
}
interface PreparedFile {
  id: string;
  file: StagedAttachment;
  size: number;
  read: () => Buffer;
  verify: () => void;
}
const signals = channel('nisyro.agent.input.attachments');
function validatePolicy(files: readonly PreparedFile[], policy: InputPolicy) {
  if (!files.some((item) => 'path' in item.file)) return;
  if (permissionGates.documentAttachment[policy.mode] === 'deny')
    throw new Error(i18nT('core.current_permissions_support_image'));
  if (policy.remote) throw new Error(i18nT('core.document_attachments_currently_only'));
}
function prepareFile(id: string, source: AttachmentSource): PreparedFile {
  const file = source.attachment(id);
  const name = file.name;
  if ('bytes' in file) {
    if (file.bytes.length > CHAT_TEXT_ATTACHMENT_MAX_BYTES)
      throw new Error(i18nT('core.text_attachment_exceeds_1'));
    const data = Buffer.from(file.bytes);
    return {
      id,
      file: { name, bytes: data },
      size: data.length,
      read: () => data,
      verify: () => {
        const latest = source.attachment(id);
        if (!('bytes' in latest) || latest.name !== name || !latest.bytes.equals(data))
          throw new Error(i18nT('core.invalid_file_reference'));
      },
    };
  }
  const path = file.path;
  const stored = inputFile(path, CHAT_DOCUMENT_MAX_BYTES);
  return {
    id,
    file: { name, path },
    size: stored.size,
    read: stored.read,
    verify: () => {
      const latest = source.attachment(id);
      if (!('path' in latest) || latest.path !== path || latest.name !== name)
        throw new Error(i18nT('core.invalid_file_reference'));
      stored.verify();
    },
  };
}
export function prepareAttachments(
  source: AttachmentSource,
  ids: readonly string[],
  references: readonly { id: string; name: string }[],
  policy: InputPolicy,
) {
  if (ids.length > CHAT_ATTACHMENT_MAX) throw new Error(i18nT('core.invalid_file_reference'));
  const started = performance.now();
  const unique = new Map<string, PreparedFile>();
  const files = ids.map((id) => {
    const existing = unique.get(id);
    if (existing) return existing;
    const prepared = prepareFile(id, source);
    unique.set(id, prepared);
    return prepared;
  });
  validatePolicy(files, policy);
  const inline = new InlineImages(source.image);
  const images = inline.prepare(references);
  const facts = {
    ...inline.facts,
    attachments: files.length,
    uniqueAttachments: unique.size,
    documents: files.filter((item) => 'path' in item.file).length,
    attachmentBytes: files.reduce((sum, item) => sum + item.size, 0),
  };
  let published = false;
  function materialize(current: InputPolicy, save: (name: string, bytes: Buffer) => string) {
    if (published) throw new Error('Input attachments were already materialized');
    if (current.ordinary !== policy.ordinary || current.remote !== policy.remote)
      throw new Error(i18nT('core.invalid_file_reference'));
    validatePolicy(files, current);
    for (const item of unique.values()) item.verify();
    const paths = new Map<string, string>();
    if (current.ordinary) {
      inline.originalFiles(save);
      for (const [id, item] of unique) paths.set(id, save(item.file.name, item.read()));
    }
    published = true;
    if (signals.hasSubscribers && (images.length || files.length))
      signals.publish({
        ...facts,
        ordinary: current.ordinary,
        remote: current.remote,
        elapsedMs: Math.round(performance.now() - started),
      });
    return current.ordinary ? files.map((item) => paths.get(item.id)!) : [];
  }
  return { images, attachments: files.map((item) => item.file), materialize };
}
