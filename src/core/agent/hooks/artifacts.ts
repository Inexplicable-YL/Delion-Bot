import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../ports';
import { textTokens } from '../context/text-cost';

const sessionBytes = 8 * 1024 * 1024;
const totalBytes = 64 * 1024 * 1024;
const maxAge = 24 * 60 * 60 * 1000;
const active = new Set<string>();
const outputs = new Map<string, string>();

export function hookReadDirectories(sessionId: string) {
  const directory = outputs.get(sessionId);
  return directory ? [{ host: directory }] : [];
}
let lane = Promise.resolve();

function serialize<T>(work: () => Promise<T>) {
  const pending = lane.then(work);
  lane = pending.then(
    () => {},
    () => {},
  );
  return pending;
}

async function reserve(root: string, bytes: number) {
  const cutoff = Date.now() - maxAge;
  const directories = await readdir(root, { withFileTypes: true });
  let used = 0;
  const stale: { path: string; size: number; mtime: number }[] = [];
  for (const entry of directories) {
    if (!entry.isDirectory() || !/^session-[\da-f-]{36}$/.test(entry.name)) continue;
    const path = join(root, entry.name);
    const files = await readdir(path, { withFileTypes: true });
    if (files.some((file) => file.name === 'outputs' && file.isDirectory())) {
      files.push(...(await readdir(join(path, 'outputs'), { withFileTypes: true })));
    }
    let size = 0;
    let mtime = (await stat(path)).mtimeMs;
    for (const file of files) {
      if (!file.isFile()) continue;
      const info = await stat(join(file.parentPath, file.name));
      size += info.size;
      mtime = Math.max(mtime, info.mtimeMs);
    }
    used += size;
    if (!active.has(path)) stale.push({ path, size, mtime });
  }
  for (const entry of stale.sort((a, b) => a.mtime - b.mtime)) {
    if (entry.mtime >= cutoff && used + bytes <= totalBytes) break;
    await rm(entry.path, { recursive: true, force: true });
    used -= entry.size;
  }
  return used + bytes <= totalBytes;
}

function excerpt(points: string[], length: number) {
  const first = Math.ceil(length / 2);
  const last = length - first;
  return points.slice(0, first).join('') + '\n…\n' + (last ? points.slice(-last).join('') : '');
}

function preview(value: string, path: string | undefined, limit: number, model?: string) {
  const footer = path ? '\nFull hook output: ' + path : '\nHook output truncated.';
  const suffix = textTokens(footer, model) <= limit ? footer : '';
  let result = suffix;
  let low = 0;
  const points = Array.from(value);
  let high = Math.min(limit * 8, points.length);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = excerpt(points, middle) + suffix;
    if (textTokens(candidate, model) <= limit) {
      result = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}

export class HookArtifacts {
  private readonly root = join(hostPorts().paths.userData(), 'hook-output');
  private readonly directory = join(this.root, 'session-' + randomUUID());
  constructor(private readonly sessionId: string) {}
  get used() {
    return active.has(this.directory);
  }
  private count = 0;
  private bytes = 0;
  private closed = false;

  private readonly transcripts = new Map<string, number>();

  transcript(name: string, text: string) {
    return serialize(async () => {
      if (this.closed) return null;
      const bytes = Buffer.byteLength(text);
      const delta = bytes - (this.transcripts.get(name) ?? 0);
      if (delta + this.bytes > sessionBytes) return null;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      active.add(this.directory);
      if (!(await reserve(this.root, delta))) return null;
      const path = join(this.directory, name + '.jsonl');
      const temp = join(this.directory, randomUUID() + '.tmp');
      try {
        await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
        await rename(temp, path);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
      this.bytes += delta;
      this.transcripts.set(name, bytes);
      return path;
    });
  }

  private async save(value: string) {
    const size = Buffer.byteLength(value);
    if (this.closed || this.count >= 64 || this.bytes + size > sessionBytes) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    active.add(this.directory);
    if (!(await reserve(this.root, size))) return;
    const directory = join(this.directory, 'outputs');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, randomUUID() + '.txt');
    await writeFile(path, value, { mode: 0o600, flag: 'wx' });
    outputs.set(this.sessionId, directory);
    this.bytes += size;
    this.count++;
    return path;
  }

  async bound(value: string, limit = 4096, model?: string) {
    if (
      !limit ||
      (value.length <= limit && /^[\x20-\x7e]*$/.test(value)) ||
      textTokens(value, model) <= limit
    )
      return value;
    const path = await serialize(() => this.save(value)).catch(() => undefined);
    return preview(value, path, limit, model);
  }

  async close() {
    this.closed = true;
    if (outputs.get(this.sessionId) === join(this.directory, 'outputs'))
      outputs.delete(this.sessionId);
    if (!active.has(this.directory) && !this.count) return;
    await serialize(async () => {
      active.delete(this.directory);
      await rm(this.directory, { recursive: true, force: true });
    });
  }
}
