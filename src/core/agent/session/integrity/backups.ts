import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { writeDurably } from '../../../data/diagnostics/crash';
import { reportWriteFailure } from '../../../data/diagnostics/health';
import {
  diagnosticsPaths,
  ensurePrivateDirectory,
  storedFiles,
} from '../../../data/diagnostics/paths';
import { hostPorts } from '../../../ports';

export const backupLimits = {
  files: 20,
  totalBytes: 256 * 1024 * 1024,
  days: 30,
} as const;

const pattern = /^([\w-]{1,80})-\d{17}-[\da-f]{8}\.jsonl$/;
const dayMs = 24 * 60 * 60_000;

const directory = () => diagnosticsPaths(hostPorts().paths.userData()).backups;
const ownerOf = (name: string) => pattern.exec(name)?.[1];
const digest = (content: Buffer) => createHash('sha256').update(content).digest('hex');

export const sessionBackups = () => storedFiles(directory(), (name) => pattern.test(name));

export function backupSession(
  sessionId: string | undefined,
  file: string,
  content: Buffer,
  now: number,
): string {
  const root = directory();
  ensurePrivateDirectory(root);
  const owner = (sessionId ?? basename(file, '.jsonl')).replace(/[^\w-]/g, '_').slice(0, 80);
  const hash = digest(content);
  const existing = sessionBackups().find(
    ({ name, path, bytes }) =>
      ownerOf(name) === owner && bytes === content.length && digest(readFileSync(path)) === hash,
  );
  if (existing) return existing.name;
  const stamp = new Date(now).toISOString().replace(/\D/g, '');
  const name = `${owner}-${stamp}-${randomUUID().slice(0, 8)}.jsonl`;
  writeDurably(join(root, name), content);
  sweepSessionBackups(now, backupLimits.days, name);
  return name;
}

function byImportance() {
  const files = sessionBackups().sort((left, right) => right.modifiedAt - left.modifiedAt);
  const owners = new Set<string | undefined>();
  const latest = files.filter(({ name }) => {
    const owner = ownerOf(name);
    if (owners.has(owner)) return false;
    owners.add(owner);
    return true;
  });
  return [...latest, ...files.filter((file) => !latest.includes(file))];
}

export function sweepSessionBackups(
  now: number,
  days: number = backupLimits.days,
  keep?: string,
): number {
  let kept = 0;
  let bytes = 0;
  let oversized = false;
  let removed = 0;
  for (const file of byImportance()) {
    const large = file.bytes > backupLimits.totalBytes;
    const fits =
      now - file.modifiedAt <= days * dayMs &&
      kept < backupLimits.files &&
      (large ? !oversized : bytes + file.bytes <= backupLimits.totalBytes);
    if (fits || file.name === keep) {
      kept++;
      if (large) oversized = true;
      else bytes += file.bytes;
      continue;
    }
    try {
      rmSync(file.path, { force: true });
      removed++;
    } catch (error) {
      reportWriteFailure('session_backups', error);
    }
  }
  return removed;
}

export function deleteSessionBackups(sessionId: string): void {
  for (const file of sessionBackups())
    if (file.name.startsWith(`${sessionId}-`)) rmSync(file.path, { force: true });
}
