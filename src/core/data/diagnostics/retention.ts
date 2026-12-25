import type { SqlDatabase } from '../../ports';
import { sweepReportSchema, type SweepReport } from '../../protocol/diagnostics';
import { auditLimits } from '../schema';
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
  sweep(policy: typeof retentionPolicy, now: number): AreaSweep;
}

export const retentionPolicy = Object.freeze({
  logDays: 7,
  logMegabytes: 64,
  recordDays: auditLimits.permission_decisions.days,
  taskDays: 30,
  artifactDays: 30,
});

const reportKey = 'diagnostics-last-sweep';
const intervalMs = 6 * 60 * 60_000;
export const dayMs = 24 * 60 * 60_000;

export function lastSweep(db: Database): SweepReport | null {
  const row = db.prepare('SELECT value FROM workspace_settings WHERE key = ?').get(reportKey) as
    { value: string } | undefined;
  if (!row) return null;
  try {
    return sweepReportSchema.parse(JSON.parse(row.value));
  } catch {
    countDiagnostic('corrupt', reportKey);
    return null;
  }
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
  const report: SweepReport = { at: now, areas: [] };
  for (const { area, sweep } of [...fileAreas, ...recordAreas(database), ...areas]) {
    try {
      const { removed, bytes = 0, failed = 0 } = sweep(retentionPolicy, now);
      if (failed) countDiagnostic('write-failure', `retention_${area}`, failed);
      if (removed || failed) report.areas.push({ area, removed, bytes, failed });
    } catch (error) {
      reportWriteFailure(`retention_${area}`, error);
      report.areas.push({ area, removed: 0, bytes: 0, failed: 1 });
    }
  }
  try {
    database()
      .prepare('INSERT OR REPLACE INTO workspace_settings (key, value) VALUES (?, ?)')
      .run(reportKey, JSON.stringify(report));
    saveCounters(database());
  } catch (error) {
    reportWriteFailure('retention_report', error);
  }
  logEvent('info', 'retention', 'sweep', { data: { areas: report.areas } });
  return report;
}

export function startRetention(
  database: () => Database,
  areas: readonly RetentionArea[],
): () => void {
  const safely = () => {
    try {
      sweepStorage(database, areas);
    } catch (error) {
      logEvent('error', 'retention', 'sweep-failed', { error, data: { code: errorCode(error) } });
    }
  };
  safely();
  const timer = setInterval(safely, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    try {
      saveCounters(database());
    } catch (error) {
      logEvent('error', 'retention', 'counters-lost', { error });
    }
  };
}
