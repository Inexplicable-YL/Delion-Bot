import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locateSessionFile } from '../../../core/agent/session/files';
import { sessionBranch } from '../../../core/agent/session/live';
import { row } from '../../../core/agent/session/store';

const imageReference =
  /!\[[^\]\n]*\]\(\s*<?([^()<>\n]+?\.(?:png|jpe?g|gif|webp|bmp|svg))>?(?:\s+"[^"\n]*")?\s*\)/gi;
const webReference = /^(?:https?|data|blob):/i;

const transcripts = new Map<string, { version: string; references: string[] }>();

function decodedReference(raw: string): string {
  if (/^file:/i.test(raw)) return fileURLToPath(raw);
  try {
    return decodeURI(raw);
  } catch {
    return raw;
  }
}

function assistantTexts(sessionId: string): string[] {
  return sessionBranch(sessionId).branch.flatMap((entry) =>
    entry.type === 'message' && entry.message.role === 'assistant'
      ? entry.message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : [],
  );
}

function imageReferences(sessionId: string): string[] {
  const { file } = row(sessionId);
  const stats = file ? statSync(file, { throwIfNoEntry: false }) : undefined;
  if (!stats) return [];
  const version = `${stats.mtimeMs}-${stats.size}`;
  const cached = transcripts.get(sessionId);
  if (cached?.version === version) return cached.references;
  const references = new Set<string>();
  for (const text of assistantTexts(sessionId))
    for (const match of text.matchAll(imageReference)) {
      const raw = match[1]!.trim();
      if (!webReference.test(raw)) references.add(decodedReference(raw));
    }
  const result = [...references];
  transcripts.set(sessionId, { version, references: result });
  return result;
}

export function replyImagePaths(sessionId: string): string[] {
  const paths = new Set<string>();
  for (const reference of imageReferences(sessionId)) {
    try {
      paths.add(resolve(locateSessionFile(sessionId, reference)));
    } catch {
      continue;
    }
  }
  return [...paths];
}
