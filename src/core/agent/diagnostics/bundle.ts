import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { readCrashes, type RunMarker } from '../../data/diagnostics/crash';
import { counters, logEvent } from '../../data/diagnostics/health';
import { readLog, type LogRecord } from '../../data/diagnostics/log';
import { ensurePrivateDirectory } from '../../data/diagnostics/paths';
import { Redactor } from '../../data/diagnostics/redact';
import { retentionPolicy } from '../../data/diagnostics/retention';
import { diagnosticsRuntime } from '../../data/diagnostics/runtime';
import { queryTrace } from '../../data/diagnostics/trace';
import { anonymousToolName, toolDiagnostics, toolSummary } from '../../data/tool-diagnostics';
import { hostPorts, type SqlDatabase } from '../../ports';
import type { BundleLevel, BundleRequest, BundleResult } from '../../protocol/diagnostics';
import { hookAudit } from '../hooks/audit';
import { auditSessions } from '../session/integrity/audit';
import { bundleDirectory, bundleName, sweepBundles } from './bundle-store';
import { selfCheck } from './self-check';

export interface BundleLimits {
  files: number;
  fileBytes: number;
  totalBytes: number;
}

export const bundleLimits: BundleLimits = {
  files: 64,
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 16 * 1024 * 1024,
};

type Tier = 'summary' | 'redacted-text' | 'timeline';

interface BundleEntry {
  path: string;
  tier: Tier;
  bytes: number;
  sha256: string;
  records?: number;
  truncated: boolean;
}

interface OmittedEntry {
  path: string;
  tier: Tier;
  reason: 'privacy-level' | 'file-limit' | 'size-limit' | 'unavailable';
}

const tiers: Record<BundleLevel, readonly Tier[]> = {
  minimal: ['summary'],
  standard: ['summary', 'redacted-text'],
  extended: ['summary', 'redacted-text', 'timeline'],
};
const timelineSessions = 20;
const timelineEntries = 1000;
const excluded = [
  'Conversation text, prompts, model replies and reasoning',
  'Request and response bodies, headers, API keys and other credentials',
  'Tool arguments, tool output and file contents',
  'Absolute file paths and web addresses in log messages (replaced by placeholders)',
  'Session files, session backups, attachments and the database itself',
  'Conversation titles, project names, account names and email addresses',
];
const notice =
  'Log messages are written by the app and its components. Automatic redaction can miss private details, so review the files before sharing them.';

class Aliases {
  private readonly names = new Map<string, string>();
  private readonly totals = new Map<string, number>();

  get(kind: string, id: string): string {
    const key = `${kind}\0${id}`;
    const known = this.names.get(key);
    if (known) return known;
    const total = (this.totals.get(kind) ?? 0) + 1;
    this.totals.set(kind, total);
    const name = `${kind}-${total}`;
    this.names.set(key, name);
    return name;
  }
}

class BundleWriter {
  readonly zip = new ZipFile();
  readonly entries: BundleEntry[] = [];
  readonly omitted: OmittedEntry[] = [];
  private total = 0;

  constructor(
    private readonly level: BundleLevel,
    private readonly limits: BundleLimits,
    private readonly mtime: Date,
  ) {}

  add(tier: Tier, path: string, create: () => unknown): void {
    if (!this.accepts(tier, path)) return;
    let content: string;
    try {
      content = JSON.stringify(create(), null, 2) + '\n';
    } catch (error) {
      this.failed(tier, path, error);
      return;
    }
    if (Buffer.byteLength(content) > this.room()) {
      this.omitted.push({ path, tier, reason: 'size-limit' });
      return;
    }
    this.store(tier, path, Buffer.from(content), { truncated: false });
  }

  addLines(tier: Tier, path: string, create: () => { lines: unknown[]; truncated: boolean }): void {
    if (!this.accepts(tier, path)) return;
    try {
      const { lines, truncated } = create();
      const kept: string[] = [];
      let room = this.room();
      for (const line of lines) {
        const text = JSON.stringify(line) + '\n';
        room -= Buffer.byteLength(text);
        if (room < 0) break;
        kept.push(text);
      }
      this.store(tier, path, Buffer.from(kept.reverse().join('')), {
        records: kept.length,
        truncated: truncated || kept.length < lines.length,
      });
    } catch (error) {
      this.failed(tier, path, error);
    }
  }

  finish(manifest: object): void {
    const content = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    this.zip.addBuffer(content, 'manifest.json', { mtime: this.mtime });
    this.zip.end();
  }

  private accepts(tier: Tier, path: string) {
    const reason = !tiers[this.level].includes(tier)
      ? 'privacy-level'
      : this.entries.length + 1 >= this.limits.files
        ? 'file-limit'
        : this.room() <= 0
          ? 'size-limit'
          : undefined;
    if (reason) this.omitted.push({ path, tier, reason });
    return !reason;
  }

  private room() {
    return Math.min(this.limits.fileBytes, this.limits.totalBytes - this.total);
  }

  private store(
    tier: Tier,
    path: string,
    content: Buffer,
    details: { records?: number; truncated: boolean },
  ) {
    this.zip.addBuffer(content, path, { mtime: this.mtime });
    this.total += content.length;
    this.entries.push({
      path,
      tier,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
      ...details,
    });
  }

  private failed(tier: Tier, path: string, error: unknown) {
    logEvent('error', 'bundle', 'section-failed', { error, data: { path } });
    this.omitted.push({ path, tier, reason: 'unavailable' });
  }
}

function requestSummary(db: SqlDatabase, since: number) {
  const rows = db
    .prepare(
      `SELECT json_extract(metrics, '$.outcome') AS outcome,
         json_extract(metrics, '$.httpStatus') AS httpStatus,
         json_extract(metrics, '$.failure') AS failure,
         json_extract(metrics, '$.summary') AS summary,
         COUNT(*) AS count,
         CAST(AVG(json_extract(metrics, '$.durationMs')) AS INTEGER) AS averageMs,
         MAX(json_extract(metrics, '$.durationMs')) AS longestMs
       FROM model_attempts
       WHERE json_valid(metrics) AND COALESCE(created_at, 0) >= ?
       GROUP BY 1, 2, 3, 4 ORDER BY count DESC LIMIT 100`,
    )
    .all(since);
  const { corrupt } = db
    .prepare('SELECT COUNT(*) AS corrupt FROM model_attempts WHERE NOT json_valid(metrics)')
    .get() as { corrupt: number };
  return { corrupt, groups: rows };
}

function permissionSummary(db: SqlDatabase, since: number) {
  return db
    .prepare(
      `SELECT capability, decision, scope, COUNT(*) AS count,
         SUM(tool_call_id IS NOT NULL) AS linkedToTool
       FROM permission_decisions WHERE decided_at >= ?
       GROUP BY capability, decision, scope ORDER BY count DESC LIMIT 100`,
    )
    .all(new Date(since).toISOString());
}

function traceSummary(db: SqlDatabase, since: number) {
  return db
    .prepare(
      `SELECT kind, name, status, COUNT(*) AS count,
         CAST(AVG(duration_ms) AS INTEGER) AS averageMs, MAX(duration_ms) AS longestMs
       FROM trace_events WHERE at >= ?
       GROUP BY kind, name, status ORDER BY count DESC LIMIT 200`,
    )
    .all(since);
}

function anonymousDetails(details: unknown, aliases: Aliases): unknown {
  if (typeof details !== 'object' || details === null || !('previous' in details)) return details;
  const { previous } = details;
  if (typeof previous !== 'object' || previous === null) return details;
  const { run, pid: _pid, ...rest } = previous as Partial<RunMarker>;
  return { ...details, previous: { ...rest, ...(run && { run: aliases.get('run', run) }) } };
}

function anonymousRecord(record: LogRecord, aliases: Aliases) {
  const { run, sessionId, turnId, traceId, pid: _pid, data, ...rest } = record;
  return {
    ...rest,
    ...(data !== undefined && { data: anonymousDetails(data, aliases) }),
    run: aliases.get('run', run),
    ...(sessionId && { sessionId: aliases.get('session', sessionId) }),
    ...(turnId && { turnId: aliases.get('turn', turnId) }),
    ...(traceId && { traceId: aliases.get('trace', traceId) }),
  };
}

function timeline(db: SqlDatabase, sessionId: string, aliases: Aliases) {
  const { total, entries } = queryTrace(db, { sessionId, limit: timelineEntries });
  const alias = (kind: string, id: string | null) => (id === null ? null : aliases.get(kind, id));
  return {
    session: aliases.get('session', sessionId),
    total,
    entries: entries.map(({ id, parentId, turnId, name, attributes, kind, ...entry }) => {
      const {
        attemptId: _attempt,
        traceId: _trace,
        toolUseId: _toolUse,
        ruleId: _rule,
        blockedBy: _blockedBy,
        provider: _provider,
        model: _model,
        targetModel: _targetModel,
        ...details
      } = attributes;
      return {
        ...entry,
        kind,
        name: kind === 'request' ? kind : kind === 'tool' ? anonymousToolName(name) : name,
        id: alias('event', id),
        parentId: alias('event', parentId),
        turnId: alias('turn', turnId),
        attributes: details,
      };
    }),
    tools: toolDiagnostics(db, sessionId).metrics,
  };
}

function recentSessions(db: SqlDatabase, since: number) {
  return (
    db
      .prepare(
        `SELECT session_id AS id, MAX(at) AS last FROM (
           SELECT session_id, started_at AS at FROM tool_audit
           UNION ALL SELECT session_id, COALESCE(created_at, 0) FROM model_attempts
           UNION ALL SELECT session_id, at FROM trace_events
         ) WHERE at >= ? GROUP BY session_id ORDER BY last DESC LIMIT ${timelineSessions}`,
      )
      .all(since) as { id: string }[]
  ).map(({ id }) => id);
}

async function digestFile(zip: ZipFile, path: string) {
  const hash = createHash('sha256');
  await pipeline(
    zip.outputStream,
    async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(path, { flags: 'wx', mode: 0o600 }),
  );
  return hash.digest('hex');
}

export async function createBundle(
  request: BundleRequest,
  limits: BundleLimits = bundleLimits,
): Promise<BundleResult> {
  const { level, days } = request;
  const now = Date.now();
  const since = now - days * 24 * 60 * 60_000;
  const db = hostPorts().database();
  const runtime = diagnosticsRuntime();
  const redactor = new Redactor({ strict: true, limits: { items: timelineEntries, depth: 8 } });
  const aliases = new Aliases();
  const writer = new BundleWriter(level, limits, new Date(now));
  const audit = await auditSessions();
  const health = await selfCheck({ deep: true, audit });
  runtime?.log.flush();

  writer.add('summary', 'health.json', () => redactor.value(health));
  writer.add('summary', 'summary/tools.json', () => toolSummary(db, since));
  writer.add('summary', 'summary/requests.json', () => redactor.value(requestSummary(db, since)));
  writer.add('summary', 'summary/permissions.json', () => permissionSummary(db, since));
  writer.add('summary', 'summary/hooks.json', () => hookAudit({ limit: 1 }).summary);
  writer.add('summary', 'summary/trace.json', () => traceSummary(db, since));
  writer.add('summary', 'summary/counters.json', () => counters(db).session);
  writer.add('summary', 'summary/retention.json', () => retentionPolicy(db));
  writer.add('summary', 'sessions.json', () => ({
    ...audit,
    items: audit.items.map(({ sessionId, ...item }) => ({
      session: aliases.get('session', sessionId),
      ...item,
    })),
  }));
  writer.addLines('redacted-text', 'crashes.jsonl', () => {
    const page = runtime
      ? readCrashes(runtime.paths.crashes, 100)
      : { records: [], total: 0, corrupt: 0 };
    const records = page.records.filter(({ at }) => Date.parse(at) >= since);
    return {
      lines: records.map(({ run, sessionId, turnId, details, ...record }) => ({
        ...(redactor.value({
          ...record,
          ...(details !== undefined && { details: anonymousDetails(details, aliases) }),
        }) as object),
        run: aliases.get('run', run),
        ...(sessionId && { sessionId: aliases.get('session', sessionId) }),
        ...(turnId && { turnId: aliases.get('turn', turnId) }),
      })),
      truncated: page.corrupt > 0 || page.total > page.records.length,
    };
  });
  writer.addLines('redacted-text', 'log.jsonl', () => {
    const page = runtime
      ? readLog(runtime.paths.log, { since, limit: 20_000, bytes: limits.fileBytes * 2 })
      : { records: [], truncated: false, corrupt: 0 };
    return {
      lines: page.records.map((record) => redactor.value(anonymousRecord(record, aliases))),
      truncated: page.truncated || page.corrupt > 0,
    };
  });
  for (const sessionId of recentSessions(db, since))
    writer.add('timeline', `timeline/${aliases.get('session', sessionId)}.json`, () =>
      redactor.value(timeline(db, sessionId, aliases)),
    );

  const { entries, omitted } = writer;
  writer.finish({
    schemaVersion: 1,
    createdAt: new Date(now).toISOString(),
    level,
    days,
    uploaded: false,
    app: { version: runtime?.host.version ?? 'unknown', ...runtime?.host.versions },
    limits,
    tiers: tiers[level],
    files: entries,
    omitted,
    redactions: redactor.counts,
    excluded,
    notice,
  });

  const directory = bundleDirectory();
  ensurePrivateDirectory(directory);
  const name = bundleName(now);
  const path = join(directory, name);
  const temporary = `${path}.${randomUUID()}.tmp`;
  let sha256: string;
  try {
    sha256 = await digestFile(writer.zip, temporary);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  sweepBundles(now, retentionPolicy(db).artifactDays);
  logEvent('info', 'bundle', 'created', {
    data: { level, days, files: entries.length + 1, omitted: omitted.length },
  });
  return {
    name,
    createdAt: now,
    bytes: (await stat(path)).size,
    level,
    sha256,
    files: entries.length + 1,
    omitted: omitted.length,
    redactions: Object.values(redactor.counts).reduce((sum, count) => sum + count, 0),
  };
}
