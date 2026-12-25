import { readFile, stat } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { errorCode } from '../../../data/diagnostics/redact';
import { hostPorts } from '../../../ports';
import { compareHistory, storedIntegrity, type IntegrityStatus } from './check';
import {
  hasIssue,
  historyIssues,
  inspectSession,
  repairableIssues,
  type IssueCounts,
} from './inspect';

export interface SessionAuditItem {
  sessionId: string;
  status: IntegrityStatus | 'missing' | 'skipped';
  bytes: number;
  entries: number;
  verified: boolean;
  issues: IssueCounts;
  repairedAt: number | null;
  code?: string;
}

export interface SessionAudit {
  total: number;
  checked: number;
  skipped: number;
  items: SessionAuditItem[];
}

export interface SessionAuditLimits {
  sessions: number;
  totalBytes: number;
  fileBytes: number;
}

export const sessionAuditLimits: SessionAuditLimits = {
  sessions: 500,
  totalBytes: 512 * 1024 * 1024,
  fileBytes: 128 * 1024 * 1024,
};

async function auditFile(sessionId: string, file: string, bytes: number) {
  const stored = storedIntegrity(sessionId, file);
  const content = await readFile(file);
  const inspection = inspectSession(content);
  const issues: IssueCounts = {
    ...inspection.issues,
    ...(stored && compareHistory(stored, content)),
  };
  const damaged = hasIssue(issues, repairableIssues) || hasIssue(issues, historyIssues);
  const status: IntegrityStatus = !inspection.readable
    ? 'unreadable'
    : damaged
      ? 'damaged'
      : (stored?.repairedAt ?? null) !== null
        ? 'repaired'
        : issues['dangling-tool-call']
          ? 'interrupted'
          : 'ok';
  return {
    sessionId,
    status,
    bytes,
    entries: inspection.entries,
    verified: Boolean(stored?.bytes),
    issues,
    repairedAt: stored?.repairedAt ?? null,
  } satisfies SessionAuditItem;
}

export async function auditSessions(limits = sessionAuditLimits): Promise<SessionAudit> {
  const rows = hostPorts()
    .database()
    .prepare("SELECT id, file FROM sessions WHERE file <> '' ORDER BY updated_at DESC")
    .all() as { id: string; file: string }[];
  const items: SessionAuditItem[] = [];
  let remaining = limits.totalBytes;
  let skipped = Math.max(0, rows.length - limits.sessions);
  for (const { id, file } of rows.slice(0, limits.sessions)) {
    await setImmediate();
    const empty = {
      sessionId: id,
      bytes: 0,
      entries: 0,
      verified: false,
      issues: {},
      repairedAt: null,
    };
    try {
      const { size } = await stat(file);
      if (size > limits.fileBytes || size > remaining) {
        skipped++;
        items.push({ ...empty, status: 'skipped', bytes: size });
        continue;
      }
      remaining -= size;
      items.push(await auditFile(id, file, size));
    } catch (error) {
      const code = errorCode(error);
      items.push({ ...empty, status: code === 'ENOENT' ? 'missing' : 'unreadable', code });
    }
  }
  return { total: rows.length, checked: items.length, skipped, items };
}
