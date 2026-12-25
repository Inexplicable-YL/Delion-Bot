import { createHash, randomUUID, type Hash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  type BigIntStats,
} from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';
import { writeDurably } from '../../../data/diagnostics/crash';
import { countDiagnostic, logEvent, reportWriteFailure } from '../../../data/diagnostics/health';
import { recordTrace } from '../../../data/diagnostics/trace';
import { hostPorts } from '../../../ports';
import { t as i18nT } from '../../../protocol/i18n';
import { backupSession } from './backups';
import {
  hasIssue,
  historyIssues,
  inspectSession,
  repairableIssues,
  sessionIssues,
  type Inspection,
  type IssueCounts,
} from './inspect';
import { repairEntry } from './notice';

export const integrityStatuses = [
  'ok',
  'interrupted',
  'repaired',
  'damaged',
  'unreadable',
] as const;

export type IntegrityStatus = (typeof integrityStatuses)[number];
export type IntegritySource = 'open' | 'resume' | 'fork' | 'export' | 'run';

export interface SessionIntegrity {
  file: string;
  status: IntegrityStatus;
  bytes: number;
  entries: number;
  sha256: string;
  source: IntegritySource;
  issues: IssueCounts;
  checkedAt: number;
  repairedAt: number | null;
  backup: string | null;
}

export interface IntegrityCheck {
  sessionId?: string;
  file: string;
  source: IntegritySource;
  cwd?: string;
  repair?: boolean;
}

interface Tracked {
  file: string;
  bytes: number;
  lines: number;
  hash: Hash;
}

interface IntegrityRow {
  file: string;
  status: string;
  bytes: number;
  entries: number;
  sha256: string;
  source: string;
  issues: string;
  checked_at: number;
  repaired_at: number | null;
  backup: string | null;
}

const issueCounts = z.partialRecord(z.enum(sessionIssues), z.number().int().nonnegative());
const statusSchema = z.enum(integrityStatuses);
const readChunk = 1024 * 1024;
const recentLimit = 256;
const tracked = new Map<string, Tracked>();
const recent = new Map<string, { mtime: bigint; size: bigint; result: SessionIntegrity }>();

const digest = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const emptyDigest = digest(Buffer.alloc(0));

export function parseIssues(source: string): IssueCounts {
  try {
    const parsed = issueCounts.safeParse(JSON.parse(source));
    if (parsed.success) return parsed.data;
  } catch {
    countDiagnostic('corrupt', 'session_integrity');
    return {};
  }
  countDiagnostic('corrupt', 'session_integrity');
  return {};
}

export function storedIntegrity(sessionId: string, file: string): SessionIntegrity | undefined {
  let row: IntegrityRow | undefined;
  try {
    row = hostPorts()
      .database()
      .prepare('SELECT * FROM session_integrity WHERE session_id = ? AND file = ?')
      .get(sessionId, basename(file)) as IntegrityRow | undefined;
  } catch (error) {
    logEvent('warn', 'session', 'integrity-read-failed', { error, sessionId });
    return undefined;
  }
  if (!row) return undefined;
  const status = statusSchema.safeParse(row.status);
  if (!status.success) {
    countDiagnostic('corrupt', 'session_integrity');
    return undefined;
  }
  return {
    file: row.file,
    status: status.data,
    bytes: row.bytes,
    entries: row.entries,
    sha256: row.sha256,
    source: row.source as IntegritySource,
    issues: parseIssues(row.issues),
    checkedAt: row.checked_at,
    repairedAt: row.repaired_at,
    backup: row.backup,
  };
}

function storeIntegrity(sessionId: string, result: SessionIntegrity) {
  try {
    hostPorts()
      .database()
      .prepare(
        `INSERT INTO session_integrity
          (session_id, file, status, bytes, entries, sha256, source, issues, checked_at,
            repaired_at, backup)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           file = excluded.file, status = excluded.status, bytes = excluded.bytes, entries = excluded.entries,
           sha256 = excluded.sha256, source = excluded.source, issues = excluded.issues,
           checked_at = excluded.checked_at, repaired_at = excluded.repaired_at,
           backup = excluded.backup`,
      )
      .run(
        sessionId,
        result.file,
        result.status,
        result.bytes,
        result.entries,
        result.sha256,
        result.source,
        JSON.stringify(result.issues),
        result.checkedAt,
        result.repairedAt,
        result.backup,
      );
  } catch (error) {
    reportWriteFailure('session_integrity', error, { sessionId });
  }
}

export function compareHistory(
  stored: Pick<SessionIntegrity, 'bytes' | 'sha256'>,
  content: Buffer,
): IssueCounts {
  if (content.length < stored.bytes) return { 'history-shortened': 1 };
  return digest(content.subarray(0, stored.bytes)) === stored.sha256
    ? {}
    : { 'history-changed': 1 };
}

function settled({ status, issues, repairedAt }: SessionIntegrity) {
  return (
    status !== 'unreadable' &&
    (status !== 'damaged' || repairedAt !== null || !hasIssue(issues, repairableIssues))
  );
}

function headerLine(file: string, cwd: string | undefined, now: number) {
  const [stamp = '', id = ''] = basename(file, '.jsonl').split('_');
  const time = Date.parse(
    stamp.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z)$/, '$1:$2:$3.$4'),
  );
  return JSON.stringify({
    type: 'session',
    version: 3,
    id: id || randomUUID(),
    timestamp: new Date(Number.isNaN(time) ? now : time).toISOString(),
    cwd: cwd ?? '',
  });
}

function rewrite(check: IntegrityCheck, content: Buffer, issues: IssueCounts, now: number) {
  const { sessionId, file, cwd } = check;
  const backup = backupSession(sessionId, file, content, now);
  const lines: string[] = [];
  const { leaf, entries } = inspectSession(content, {
    emit: (line) => lines.push(line),
    header: () => headerLine(file, cwd, now),
  });
  lines.push(JSON.stringify(repairEntry(leaf, randomUUID().slice(0, 13), issues, now)));
  const repaired = Buffer.from(lines.join('\n') + '\n');
  writeDurably(file, repaired);
  return { backup, entries: entries + 1, repaired };
}

function announce(check: IntegrityCheck, result: SessionIntegrity) {
  const { sessionId, source } = check;
  const { status, issues, bytes, entries, backup } = result;
  const kinds = Object.entries(issues);
  const damage = kinds.reduce(
    (sum, [kind, count]) => (kind === 'dangling-tool-call' ? sum : sum + count),
    0,
  );
  countDiagnostic('corrupt', 'session_files', damage);
  if (result.repairedAt !== null) countDiagnostic('repaired', 'session_files');
  if (kinds.length)
    logEvent(status === 'interrupted' ? 'info' : 'warn', 'session', 'integrity', {
      ...(sessionId && { sessionId }),
      data: { source, status, issues, bytes, entries, backup: backup !== null },
    });
  if (sessionId && (kinds.length || source === 'fork' || source === 'export'))
    recordTrace(() => hostPorts().database(), {
      sessionId,
      kind: 'session',
      name: source,
      status,
      attributes: { ...issues, bytes, entries, backup: backup !== null },
    });
}

function openSession(file: string): number | undefined {
  try {
    return openSync(file, 'r');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

function remember(file: string, info: BigIntStats, result: SessionIntegrity) {
  recent.delete(file);
  if (recent.size >= recentLimit) recent.delete(recent.keys().next().value!);
  recent.set(file, { mtime: info.mtimeNs, size: info.size, result });
}

function carryOver(stored: SessionIntegrity | undefined, result: SessionIntegrity) {
  if (result.status === 'unreadable')
    return { ...result, bytes: stored?.bytes ?? 0, sha256: stored?.sha256 ?? emptyDigest };
  const { status, issues, repairedAt, backup } = stored ?? result;
  const clean = result.status === 'ok' || result.status === 'interrupted';
  if (!stored || !clean || !settled(stored) || (status !== 'repaired' && status !== 'damaged'))
    return result;
  return { ...result, status, issues, repairedAt, backup };
}

function unreadable(file: string) {
  return new Error(i18nT('core.unable_to_read_session', { value0: file }));
}

function missingFile({ sessionId, file, source }: IntegrityCheck): undefined {
  const stored = sessionId === undefined ? undefined : storedIntegrity(sessionId, file);
  if (sessionId === undefined || !stored?.bytes) return undefined;
  if (stored.status !== 'unreadable') {
    const lost: SessionIntegrity = {
      ...stored,
      status: 'unreadable',
      issues: { 'history-shortened': 1 },
      source,
      checkedAt: Date.now(),
      repairedAt: null,
    };
    storeIntegrity(sessionId, lost);
    announce({ sessionId, file, source }, lost);
  }
  throw unreadable(file);
}

export function verifySessionFile(check: IntegrityCheck): SessionIntegrity | undefined {
  const { file } = check;
  const descriptor = openSession(file);
  if (descriptor === undefined) return missingFile(check);
  let info: BigIntStats;
  let content: Buffer;
  try {
    info = fstatSync(descriptor, { bigint: true });
    const known = recent.get(file);
    if (known?.mtime === info.mtimeNs && known.size === info.size && settled(known.result))
      return known.result;
    content = readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  return verifyContent(check, info, content);
}

function verifyContent(
  check: IntegrityCheck,
  info: BigIntStats,
  content: Buffer,
): SessionIntegrity | undefined {
  const { sessionId, file } = check;
  const stored = sessionId === undefined ? undefined : storedIntegrity(sessionId, file);
  const now = Date.now();
  if (
    stored &&
    settled(stored) &&
    stored.bytes === content.length &&
    stored.sha256 === digest(content)
  ) {
    remember(file, info, stored);
    return stored;
  }
  if (!content.length && !stored?.bytes) return undefined;
  const inspection = inspectSession(content);
  const history = stored ? compareHistory(stored, content) : {};
  const issues: IssueCounts = { ...inspection.issues, ...history };
  const found = resolveCheck(check, content, inspection, issues, now);
  if (stored?.status !== 'unreadable' || found.status !== 'unreadable') announce(check, found);
  const result = carryOver(stored, found);
  if (sessionId !== undefined) {
    storeIntegrity(sessionId, result);
    tracked.delete(sessionId);
  }
  if (result.status === 'unreadable' || (found.repairedAt === null && issues['parent-cycle']))
    throw unreadable(file);
  if (found.repairedAt === null) remember(file, info, result);
  return result;
}

function resolveCheck(
  check: IntegrityCheck,
  content: Buffer,
  inspection: Inspection,
  issues: IssueCounts,
  now: number,
): SessionIntegrity {
  const damaged = hasIssue(issues, repairableIssues);
  const historical = hasIssue(issues, historyIssues);
  const unchanged = {
    file: basename(check.file),
    ...(inspection.version >= 3
      ? { bytes: content.length, sha256: digest(content) }
      : { bytes: 0, sha256: emptyDigest }),
    entries: inspection.entries,
    source: check.source,
    issues,
    checkedAt: now,
    repairedAt: null,
    backup: null,
  };
  if (!inspection.readable) return { ...unchanged, status: 'unreadable' };
  if (!damaged && !historical)
    return { ...unchanged, status: issues['dangling-tool-call'] ? 'interrupted' : 'ok' };
  if (check.repair === false || inspection.version < 2) return { ...unchanged, status: 'damaged' };
  try {
    const { backup, entries, repaired } = rewrite(check, content, issues, now);
    return {
      ...unchanged,
      status: historical ? 'damaged' : 'repaired',
      ...(inspection.version >= 3 && { bytes: repaired.length, sha256: digest(repaired) }),
      entries,
      repairedAt: now,
      backup,
    };
  } catch (error) {
    reportWriteFailure('session_repair', error, {
      ...(check.sessionId && { sessionId: check.sessionId }),
    });
    return { ...unchanged, status: 'damaged' };
  }
}

function extend(state: Tracked, descriptor: number, size: number) {
  const buffer = Buffer.allocUnsafe(Math.min(readChunk, Math.max(1, size - state.bytes)));
  while (state.bytes < size) {
    const read = readSync(
      descriptor,
      buffer,
      0,
      Math.min(buffer.length, size - state.bytes),
      state.bytes,
    );
    if (!read) break;
    const chunk = buffer.subarray(0, read);
    state.hash.update(chunk);
    for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, at + 1)) state.lines++;
    state.bytes += read;
  }
}

export function checkpointSession(sessionId: string, file: string): void {
  if (!file) return;
  try {
    const descriptor = openSync(file, 'r+');
    let state = tracked.get(sessionId);
    try {
      fsyncSync(descriptor);
      const { size } = fstatSync(descriptor);
      if (!state || state.file !== file || state.bytes > size)
        state = { file, bytes: 0, lines: 0, hash: createHash('sha256') };
      extend(state, descriptor, size);
    } finally {
      closeSync(descriptor);
    }
    tracked.set(sessionId, state);
    const stored = storedIntegrity(sessionId, file);
    const kept = stored?.status === 'repaired' || stored?.status === 'damaged' ? stored : undefined;
    storeIntegrity(sessionId, {
      file: basename(file),
      status: kept?.status ?? 'ok',
      issues: kept?.issues ?? {},
      repairedAt: kept?.repairedAt ?? null,
      backup: kept?.backup ?? null,
      bytes: state.bytes,
      entries: Math.max(0, state.lines - 1),
      sha256: state.hash.copy().digest('hex'),
      source: 'run',
      checkedAt: Date.now(),
    });
  } catch (error) {
    tracked.delete(sessionId);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      reportWriteFailure('session_checkpoint', error, { sessionId });
  }
}

export function forgetSession(sessionId: string): void {
  tracked.delete(sessionId);
}

export function recordInterruptedCalls(sessionId: string, count: number): void {
  if (!count) return;
  countDiagnostic('repaired', 'dangling_tool_calls', count);
  logEvent('warn', 'session', 'dangling-tool-calls', { sessionId, data: { count } });
  recordTrace(() => hostPorts().database(), {
    sessionId,
    kind: 'session',
    name: 'dangling-tool-calls',
    status: 'repaired',
    attributes: { count },
  });
}
