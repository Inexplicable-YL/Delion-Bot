import { statfs } from 'node:fs/promises';
import { counters, logEvent } from '../../data/diagnostics/health';
import { auditWriter } from '../../data/diagnostics/audit-writer';
import { readCrashes } from '../../data/diagnostics/crash';
import { lastSweep, retentionPolicy } from '../../data/diagnostics/retention';
import { diagnosticsRuntime } from '../../data/diagnostics/runtime';
import { auditLimits } from '../../data/schema';
import { hostPorts, type SqlDatabase } from '../../ports';
import { healthLevels, type DiagnosticsHealth, type HealthLevel } from '../../protocol/diagnostics';
import { auditSessions, type SessionAudit } from '../session/integrity/audit';
import { diagnosticUsage, type AreaUsage } from './areas';

type Section<Key extends keyof DiagnosticsHealth> = DiagnosticsHealth[Key];

const recentMs = 24 * 60 * 60_000;
const lowSpace = 1024 * 1024 * 1024;
const criticalSpace = 100 * 1024 * 1024;
const maxProblems = 20;

const countedTables: readonly (readonly [string, number | null])[] = [
  ['tool_audit', auditLimits.tool_audit.total],
  ['model_attempts', auditLimits.model_attempts.total],
  ['permission_decisions', auditLimits.permission_decisions.total],
  ['trace_events', auditLimits.trace_events.total],
  ['agent_turns', null],
  ['agent_inputs', null],
  ['agent_tasks', null],
  ['sessions', null],
];

const isRecent = (at: string | null, now: number) => at !== null && now - Date.parse(at) < recentMs;

function attempt<Result>(section: string, read: () => Result, fallback: Result): Result {
  try {
    return read();
  } catch (error) {
    logEvent('error', 'self-check', 'section-failed', { error, data: { section } });
    return fallback;
  }
}

function checkDatabase(
  db: SqlDatabase,
  areas: readonly AreaUsage[],
  deep: boolean,
): Section<'database'> {
  const bytes = areas.find(({ area }) => area === 'database')?.bytes ?? 0;
  const pages = db.prepare('PRAGMA page_count').get() as { page_count: number };
  const size = db.prepare('PRAGMA page_size').get() as { page_size: number };
  const main = pages.page_count * size.page_size;
  const problems: string[] = [];
  if (deep) {
    const rows = db.prepare(`PRAGMA quick_check(${maxProblems})`).all() as {
      quick_check: string;
    }[];
    problems.push(
      ...rows.flatMap(({ quick_check }) => (quick_check === 'ok' ? [] : [quick_check])),
    );
    const broken = new Map<string, number>();
    for (const { table } of db.prepare('PRAGMA foreign_key_check').all() as { table: string }[])
      broken.set(table, (broken.get(table) ?? 0) + 1);
    problems.push(...[...broken].map(([table, rows]) => `foreign key: ${table} (${rows})`));
  }
  return {
    status: problems.length ? 'error' : 'ok',
    bytes: main,
    walBytes: Math.max(0, bytes - main),
    checked: deep,
    problems: problems.slice(0, maxProblems),
  };
}

function checkMigrations(): Section<'migrations'> {
  const status = diagnosticsRuntime()?.host.migrations();
  if (!status)
    return {
      status: 'warning',
      applied: 0,
      expected: 0,
      missing: [],
      unknown: [],
      lastAppliedAt: null,
    };
  return { ...status, status: status.missing.length || status.unknown.length ? 'error' : 'ok' };
}

function checkWrites(list: DiagnosticsHealth['counters'], now: number): Section<'writes'> {
  const total = (kind: DiagnosticsHealth['counters'][number]['kind']) =>
    list.reduce((sum, item) => (item.kind === kind ? sum + item.count : sum), 0);
  const failures = list.filter(({ kind }) => kind === 'write-failure' || kind === 'dropped');
  const lastFailureAt =
    failures
      .map(({ lastAt }) => lastAt)
      .sort()
      .at(-1) ?? null;
  const pending = auditWriter.pending;
  return {
    status: pending || isRecent(lastFailureAt, now) ? 'warning' : 'ok',
    failures: total('write-failure'),
    dropped: total('dropped'),
    corrupt: total('corrupt'),
    repaired: total('repaired'),
    truncated: total('truncated'),
    pending,
    lastFailureAt,
  };
}

function checkLog(areas: readonly AreaUsage[], limitBytes: number): Section<'log'> {
  const log = diagnosticsRuntime()?.log;
  const { files = 0, bytes = 0 } = areas.find(({ area }) => area === 'log') ?? {};
  if (!log)
    return {
      status: 'warning',
      enabled: false,
      files,
      bytes,
      limitBytes,
      pending: 0,
      failures: 0,
    };
  const writable = log.flush();
  const { pending, failures } = log.health();
  return {
    status: writable ? 'ok' : 'error',
    enabled: true,
    files,
    bytes,
    limitBytes,
    pending,
    failures,
  };
}

function checkCrashes(now: number): Section<'crashes'> {
  const runtime = diagnosticsRuntime();
  const page = runtime
    ? readCrashes(runtime.paths.crashes, 5)
    : { records: [], corrupt: 0, total: 0 };
  const uncleanExit = runtime?.previous !== undefined;
  return {
    status:
      uncleanExit || page.records.some(({ at }) => isRecent(at, now)) || page.corrupt
        ? 'warning'
        : 'ok',
    total: page.total,
    corrupt: page.corrupt,
    uncleanExit,
    recent: page.records.map(({ at, kind, process }) => ({ at, kind, process })),
  };
}

const emptySessions = {
  total: 0,
  checked: 0,
  ok: 0,
  interrupted: 0,
  repaired: 0,
  damaged: 0,
  unreadable: 0,
  missing: 0,
  skipped: 0,
};

const sessionStatuses = [
  'ok',
  'interrupted',
  'repaired',
  'damaged',
  'unreadable',
  'missing',
] as const;

function sessionStatus({ damaged, unreadable, missing }: typeof emptySessions): HealthLevel {
  if (unreadable || missing) return 'error';
  return damaged ? 'warning' : 'ok';
}

function checkSessions(db: SqlDatabase, audit: SessionAudit | undefined): Section<'sessions'> {
  const result = { ...emptySessions };
  if (audit) {
    const { total, skipped, items } = audit;
    Object.assign(result, { total, skipped, checked: total - skipped });
    for (const { status } of items) if (status !== 'skipped') result[status]++;
    return { ...result, status: sessionStatus(result) };
  }
  const { total } = db.prepare("SELECT COUNT(*) AS total FROM sessions WHERE file <> ''").get() as {
    total: number;
  };
  const rows = db
    .prepare('SELECT status, COUNT(*) AS count FROM session_integrity GROUP BY status')
    .all() as { status: string; count: number }[];
  result.total = total;
  for (const { status, count } of rows) {
    const known = sessionStatuses.find((name) => name === status);
    if (known) result[known] += count;
    result.checked += count;
  }
  return { ...result, status: sessionStatus(result) };
}

async function checkStorage(areas: AreaUsage[]): Promise<Section<'storage'>> {
  try {
    const { bavail, bsize } = await statfs(hostPorts().paths.userData());
    const freeBytes = bavail * bsize;
    return {
      status: freeBytes < criticalSpace ? 'error' : freeBytes < lowSpace ? 'warning' : 'ok',
      freeBytes,
      areas,
    };
  } catch (error) {
    logEvent('warn', 'self-check', 'free-space-unknown', { error });
    return { status: 'warning', freeBytes: null, areas };
  }
}

const worst = (levels: readonly HealthLevel[]) =>
  healthLevels[Math.max(0, ...levels.map((level) => healthLevels.indexOf(level)))]!;

export async function selfCheck({
  deep = false,
  audit,
}: { deep?: boolean; audit?: SessionAudit } = {}): Promise<DiagnosticsHealth> {
  const now = Date.now();
  const db = hostPorts().database();
  const areas = attempt('storage', diagnosticUsage, []);
  const sessions = await (deep && !audit ? auditSessions() : Promise.resolve(audit))
    .then((result) => checkSessions(db, result))
    .catch((error: unknown): Section<'sessions'> => {
      logEvent('error', 'self-check', 'section-failed', { error, data: { section: 'sessions' } });
      return { ...emptySessions, status: 'error' };
    });
  const storage = await checkStorage(areas);
  const log = attempt<Section<'log'>>(
    'log',
    () => checkLog(areas, retentionPolicy(db).logMegabytes * 1024 * 1024),
    { status: 'error', enabled: false, files: 0, bytes: 0, limitBytes: 0, pending: 0, failures: 0 },
  );
  const list = attempt('counters', () => counters(db).total, []);
  const sections = {
    database: attempt('database', () => checkDatabase(db, areas, deep), {
      status: 'error',
      bytes: 0,
      walBytes: 0,
      checked: deep,
      problems: [],
    }),
    migrations: attempt('migrations', checkMigrations, {
      status: 'error',
      applied: 0,
      expected: 0,
      missing: [],
      unknown: [],
      lastAppliedAt: null,
    }),
    writes: checkWrites(list, now),
    log,
    crashes: attempt('crashes', () => checkCrashes(now), {
      status: 'error',
      total: 0,
      corrupt: 0,
      uncleanExit: false,
      recent: [],
    }),
    sessions,
    storage,
  } satisfies Partial<DiagnosticsHealth>;
  return {
    checkedAt: now,
    deep,
    status: worst(Object.values(sections).map(({ status }) => status)),
    ...sections,
    tables: countedTables.map(([name, limit]) => ({
      name,
      limit,
      rows: attempt(
        name,
        () => (db.prepare(`SELECT COUNT(*) AS rows FROM ${name}`).get() as { rows: number }).rows,
        0,
      ),
    })),
    counters: list,
    lastSweep: attempt('retention', () => lastSweep(db), null),
  };
}
