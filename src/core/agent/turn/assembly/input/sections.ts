import { channel } from 'node:diagnostics_channel';
import type { PublishedReferences } from './references';
import type { StagedAttachment } from '../attachment-batch';
import type { UserMessageMeta } from './envelope';
import {
  sourcesBlock,
  sessionsBlock,
  uploadsBlock,
  repliesBlock,
  changesBlock,
  fileBlock,
  readFrame,
} from './framing';
import { locateBody } from './native-tokens';
import { t } from '../../../../protocol/i18n';
const diagnostics = channel('nisyro.agent.turn.input_sections');
type Section =
  'sources' | 'sessions' | 'uploads' | 'text' | 'document' | 'reply' | 'change' | 'instructions';
interface Frame {
  start: number;
  length: number;
}
export interface InputAttachment {
  name: string;
  id?: string;
  path?: string;
  frame?: Frame;
}
interface SectionInput {
  references: PublishedReferences;
  files: readonly StagedAttachment[];
  ids: readonly string[];
  instructions?: string;
  ordinary: boolean;
}
export function inputSections(input: SectionInput) {
  const { references, files, ids, instructions, ordinary } = input;
  const { sources, sessions, replies, changes } = references;
  const sizes: Partial<Record<Section, number>> = {};
  const parts: string[] = [];
  let offset = 0;
  let bytes = 0;
  function append(kind: Section, text: string) {
    const size = Buffer.byteLength(text);
    if (bytes + size > 16 * 1024 * 1024) throw new Error(t('core.the_input_exceeds_the'));
    const frame = { start: offset, length: text.length };
    sizes[kind] = (sizes[kind] ?? 0) + size;
    parts.push(text);
    offset += text.length;
    bytes += size;
    return frame;
  }
  if (sources.length) append('sources', sourcesBlock(sources.map(({ key }) => key)));
  if (sessions.length) append('sessions', sessionsBlock(sessions));
  const attachments: InputAttachment[] = files.map((file, index) => {
    const item: InputAttachment = { id: ids[index], name: file.name };
    if (ordinary) return item;
    const text = fileBlock(file);
    if ('path' in file) append('document', text);
    else item.frame = append('text', text);
    return item;
  });
  const feedback = () => {
    if (replies.length) append('reply', repliesBlock(replies));
    if (changes.length) append('change', changesBlock(changes));
    if (instructions) append('instructions', instructions + '\n\n');
  };
  return (uploads: readonly string[]) => {
    if (uploads.length !== (ordinary ? files.length : 0))
      throw new Error(t('core.invalid_file_reference'));
    if (uploads.length) {
      for (const [index, path] of uploads.entries()) attachments[index]!.path = path;
      append('uploads', uploadsBlock([...new Set(uploads)]));
    }
    feedback();
    if (diagnostics.hasSubscribers)
      diagnostics.publish({
        ...references.facts,
        bytes,
        sizes,
        ordinary,
        attachments: attachments.length,
        uniqueUploads: new Set(uploads).size,
      });
    return { prefix: parts.join(''), attachments };
  };
}
export function archivedText(meta: UserMessageMeta, rest: string) {
  const files = meta.attachments ?? [];
  const result = new Map<number, string>();
  if (!files.some((file) => file.frame)) return result;
  const limit = meta.body ? locateBody(rest, meta.body, meta.bodyOffset) : meta.bodyOffset;
  if (limit === undefined || limit > rest.length) return result;
  let cursor = 0;
  for (const [index, { frame, name, path }] of files.entries()) {
    if (!frame || path) continue;
    const { start, length } = frame;
    if (start < cursor || length <= 0 || start + length > limit) continue;
    const data = readFrame(rest.slice(start, start + length), name);
    if (data === undefined) continue;
    result.set(index, data);
    cursor = start + length;
  }
  return result;
}
