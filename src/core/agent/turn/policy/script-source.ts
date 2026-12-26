import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { commandLocation, type ProtectedLocations } from './paths';
import type { FileInput, ScriptLanguage } from './command-surface';
import { languageFor } from './command-surface';
function candidates(input: FileInput) {
  const file = commandLocation(input.cwd, input.file);
  if (!file) return [];
  if ((!input.module && input.language !== 'javascript') || path.extname(file)) return [file];
  return [
    file,
    ...['.js', '.cjs', '.mjs', '.ts', '.json', '/index.js', '/index.ts'].map((ext) => file + ext),
  ];
}
function detect(source: string): ScriptLanguage | undefined {
  const line = source.slice(0, 160).split(/\r?\n/, 1)[0] ?? '';
  if (!line.startsWith('#!')) return;
  if (/\b(?:bash|sh|zsh)\b/.test(line)) return 'bash';
  if (/\b(?:node|bun|deno)\b/.test(line)) return 'javascript';
  if (/\bpython[\d.]*\b/.test(line)) return 'python';
  if (/\bpwsh\b/.test(line)) return 'powershell';
}
interface Source {
  location: string;
  identity: string;
  bytes: number;
  source?: string;
  language?: ScriptLanguage;
}
async function stillBound(file: string, location: string, entry: BigIntStats) {
  const resolved = await realpath(file).catch(() => undefined);
  if (resolved !== location) return false;
  const current = await lstat(location, { bigint: true }).catch(() => undefined);
  return (
    current?.isFile() &&
    current.dev === entry.dev &&
    current.ino === entry.ino &&
    current.size === entry.size &&
    current.mtimeNs === entry.mtimeNs &&
    current.ctimeNs === entry.ctimeNs
  );
}
export async function scriptSource(
  input: FileInput,
  scope: ProtectedLocations,
  remaining: number,
  signal: AbortSignal,
): Promise<Source | undefined> {
  for (const file of candidates(input)) {
    signal.throwIfAborted();
    if (!scope.permitsSource(file)) return;
    const location = await realpath(file).catch(() => undefined);
    if (!location) continue;
    if (!scope.permitsSource(location)) return { location, identity: 'external', bytes: 0 };
    const handle = await open(
      location,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    ).catch((error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'EISDIR' ? null : undefined,
    );
    if (handle === null) continue;
    if (!handle) return { location, identity: 'unreadable', bytes: 0 };
    try {
      const entry = await handle.stat({ bigint: true });
      if (!entry.isFile()) continue;
      if (!(await stillBound(file, location, entry)))
        return { location, identity: 'changed', bytes: 0 };
      const identity = [entry.dev, entry.ino, entry.size, entry.mtimeNs, entry.ctimeNs].join(':');
      if (entry.size > BigInt(Math.min(remaining, 512 * 1024)))
        return { location, identity, bytes: 0 };
      const data = Buffer.alloc(Number(entry.size) + 1);
      let length = 0;
      while (length < data.length) {
        signal.throwIfAborted();
        const part = await handle.read(data, length, data.length - length, length);
        if (!part.bytesRead) break;
        length += part.bytesRead;
      }
      signal.throwIfAborted();
      const after = await handle.stat({ bigint: true });
      if (
        after.mtimeNs !== entry.mtimeNs ||
        after.ctimeNs !== entry.ctimeNs ||
        length !== Number(entry.size) ||
        after.size !== entry.size ||
        !(await stillBound(file, location, entry))
      )
        return { location, identity: 'changed', bytes: 0 };
      const buffer = data.subarray(0, length);
      const source =
        buffer[0] === 255 && buffer[1] === 254
          ? buffer.toString('utf16le', 2)
          : buffer.toString('utf8').replace(/^\uFEFF/, '');
      const language = input.language ?? languageFor(location) ?? detect(source);
      return {
        location,
        identity,
        bytes: length,
        source: source.includes('\0') ? undefined : source,
        language,
      };
    } finally {
      await handle.close();
    }
  }
}
