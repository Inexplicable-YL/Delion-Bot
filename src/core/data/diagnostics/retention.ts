import type { SqlDatabase } from '../../ports';
import {
  retentionPolicySchema,
  sweepReportSchema,
  type RetentionPolicy,
  type SweepReport,
} from '../../protocol/diagnostics';
import { countDiagnostic, logEvent, reportWriteFailure, saveCounters } from './health';
import { errorCode } from './redact';
import { diagnosticsRuntime } from './runtime';

type Database = Pick<SqlDatabase, 'prepare'>;

export interface AreaSweep {
  removed: number;
  bytes?: number;
  failed?: number;
}

export interface RetentionArea {
  area: string;
  sweep(policy: RetentionPolicy, now: number): AreaSweep;
}

const policyKey = 'diagnostics-retention';
const reportKey = 'diagnostics-last-sweep';
const intervalMs = 6 * 60 * 60_000;
export const dayMs = 24 * 60 * 60_000;

function readKey(db: Database, key: string): unknown {
  const row = db.prepare('SELECT value FROM workspace_settings WHERE key = ?').get(key) as
    { value: string } | undefined;
  if (!row) return undefined;
  try {
    return JSON.parse(row.value);
  } catch {
    countDiagnostic('corrupt', key);
    return undefined;
  }
}

function writeKey(db: Database, key: string, value: unknown) {
  db.prepare('INSERT OR REPLACE INTO workspace_settings (key, value) VALUES (?, ?)').run(
    key,
    JSON.stringify(value),
  );
}

export function retentionPolicy(db: Database): RetentionPolicy {
  const stored = readKey(db, policyKey);
  const values: Record<string, unknown> =
    stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
  const valid = Object.entries(retentionPolicySchema.shape).flatMap(([key, schema]) => {
    const parsed = schema.safeParse(values[key]);
    return parsed.success ? [[key, parsed.data] as const] : [];
  });
  return retentionPolicySchema.parse(Object.fromEntries(valid));
}

export function lastSweep(db: Database): SweepReport | null {
  const parsed = sweepReportSchema.safeParse(readKey(db, reportKey));
  return parsed.success ? parsed.data : null;
}

const recordTables = [
  ['tool_audit', 'started_at < ?'],
  ['model_attempts', 'COALESCE(created_at, 0) < ?'],
  ['trace_events', 'at < ?'],
  ['permission_decisions', "decided_at < strftime('%Y-%m-%dT%H:%M:%fZ', ? / 1000.0, 'unixepoch')"],
] as const;

function recordAreas(database: () => Database): RetentionArea[] {
  return recordTables.map(([table, expired]) => ({
    area: table,
    sweep: ({ recordDays }, now) => {
      const result = database()
        .prepare(`DELETE FROM ${table} WHERE ${expired}`)
        .run(now - recordDays * dayMs) as { changes: number | bigint };
      return { removed: Number(result.changes) };
    },
  }));
}

const fileAreas: RetentionArea[] = [
  {
    area: 'log',
    sweep: ({ logDays, logMegabytes }) => {
      const log = diagnosticsRuntime()?.log;
      log?.configure({ retentionDays: logDays, totalBytes: logMegabytes * 1024 * 1024 });
      return log?.sweep() ?? { removed: 0 };
    },
  },
  {
    area: 'crash_records',
    sweep: ({ artifactDays }) => {
      const crashes = diagnosticsRuntime()?.crashes;
      crashes?.configure({ retentionDays: artifactDays });
      return crashes?.sweep() ?? { removed: 0 };
    },
  },
];

export function sweepStorage(
  database: () => Database,
  areas: readonly RetentionArea[],
  now = Date.now(),
): SweepReport {
  const policy = retentionPolicy(database());
  const report: SweepReport = { at: now, areas: [] };
  for (const { area, sweep } of [...fileAreas, ...recordAreas(database), ...areas]) {
    try {
      const { removed, bytes = 0, failed = 0 } = sweep(policy, now);
      if (failed) countDiagnostic('write-failure', `retention_${area}`, failed);
      if (removed || failed) report.areas.push({ area, removed, bytes, failed });
    } catch (error) {
      reportWriteFailure(`retention_${area}`, error);
      report.areas.push({ area, removed: 0, bytes: 0, failed: 1 });
    }
  }
  try {
    writeKey(database(), reportKey, report);
    saveCounters(database());
  } catch (error) {
    reportWriteFailure('retention_report', error);
  }
  logEvent('info', 'retention', 'sweep', { data: { areas: report.areas } });
  return report;
}

let sweep: (() => SweepReport) | undefined;

export function saveRetentionPolicy(
  db: Database,
  patch: Partial<RetentionPolicy>,
): RetentionPolicy {
  const next = retentionPolicySchema.parse({ ...retentionPolicy(db), ...patch });
  writeKey(db, policyKey, next);
  sweep?.();
  return next;
}

export function startRetention(
  database: () => Database,
  areas: readonly RetentionArea[],
): () => void {
  const run = () => sweepStorage(database, areas);
  const safely = () => {
    try {
      run();
    } catch (error) {
      logEvent('error', 'retention', 'sweep-failed', { error, data: { code: errorCode(error) } });
    }
  };
  safely();
  sweep = run;
  const timer = setInterval(safely, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    sweep = undefined;
    try {
      saveCounters(database());
    } catch (error) {
      logEvent('error', 'retention', 'counters-lost', { error });
    }
  };
}
