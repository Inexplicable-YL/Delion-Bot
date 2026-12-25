import { randomUUID } from 'node:crypto';
import type { SqlDatabase } from '../../ports';
import { auditWriter } from './audit-writer';
import { countDiagnostic, type Correlation } from './health';
import { Redactor } from './redact';

export const traceKinds = [
  'request',
  'tool',
  'permission',
  'compaction',
  'context',
  'hook',
  'session',
] as const;

export type TraceKind = (typeof traceKinds)[number];

export type StoredTraceKind = Extract<TraceKind, 'compaction' | 'context' | 'hook' | 'session'>;

export interface TraceInput {
  sessionId: string;
  turnId?: string;
  spanId?: string;
  parentId?: string;
  kind: StoredTraceKind;
  name: string;
  status: string;
  at?: number;
  durationMs?: number;
  attributes?: Record<string, unknown>;
}

export interface TraceEntry {
  kind: TraceKind;
  id: string | null;
  parentId: string | null;
  turnId: string | null;
  name: string;
  status: string;
  at: number;
  durationMs: number | null;
  attributes: Record<string, unknown>;
}

export interface TraceQuery {
  sessionId: string;
  turnId?: string;
  kinds?: readonly TraceKind[];
  offset?: number;
  limit?: number;
}

type Database = Pick<SqlDatabase, 'prepare'>;

const maxAttributes = 4096;
const redactor = new Redactor({ limits: { depth: 4, items: 32, keys: 48, text: 256 } });

export class TraceScope {
  attemptId: string | undefined;
  compactionId: string | undefined;

  constructor(
    readonly sessionId: string | undefined,
    private readonly turn: () => string | undefined = () => undefined,
  ) {}

  get turnId(): string | undefined {
    return this.turn();
  }

  correlation(): Correlation {
    const { sessionId, turnId } = this;
    return { ...(sessionId && { sessionId }), ...(turnId && { turnId }) };
  }
}

function encodeAttributes(attributes: Record<string, unknown> = {}): string {
  const encoded = JSON.stringify(redactor.value(attributes));
  if (Buffer.byteLength(encoded) <= maxAttributes) return encoded;
  countDiagnostic('truncated', 'trace_attributes');
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes))
    if (typeof value === 'number' || typeof value === 'boolean') kept[key] = value;
  const reduced = JSON.stringify({ ...kept, truncated: true });
  return Buffer.byteLength(reduced) <= maxAttributes ? reduced : '{"truncated":true}';
}

export function recordTrace(database: () => Database, input: TraceInput): boolean {
  const { sessionId, turnId, durationMs } = input;
  return auditWriter.write({
    area: 'trace_events',
    database,
    correlation: { sessionId, ...(turnId && { turnId }) },
    sql: `INSERT INTO trace_events
      (session_id, turn_id, span_id, parent_id, kind, name, status, at, duration_ms, attributes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      sessionId,
      turnId ?? null,
      input.spanId ?? randomUUID(),
      input.parentId ?? null,
      input.kind,
      input.name.slice(0, 128),
      input.status.slice(0, 64),
      Math.round(input.at ?? Date.now()),
      durationMs === undefined ? null : Math.max(0, Math.round(durationMs)),
      encodeAttributes(input.attributes),
    ],
  });
}

const sources: Record<TraceKind, string> = {
  request: `SELECT 'request' AS kind, id AS seq, attempt_id AS id, parent_id AS parentId,
      turn_id AS turnId, COALESCE(created_at, 0) AS at, metrics AS detail
    FROM model_attempts WHERE session_id = ?`,
  tool: `SELECT 'tool', rowid, tool_call_id, COALESCE(parent_tool_call_id, attempt_id),
      turn_id, started_at, json_object(
        'name', tool_name, 'durationMs', duration_ms, 'children', child_count,
        'permission', permission, 'errorCode', error_code, 'attemptId', attempt_id,
        'traceId', trace_id)
    FROM tool_audit WHERE session_id = ?`,
  permission: `SELECT 'permission', rowid, request_id, tool_call_id, turn_id,
      CAST(ROUND(unixepoch(decided_at, 'subsec') * 1000) AS INTEGER), json_object(
        'name', capability, 'status', decision, 'scope', scope,
        'grants', CASE WHEN json_valid(grant_fingerprints)
          THEN json_array_length(grant_fingerprints) ELSE 0 END)
    FROM permission_decisions WHERE session_id = ?`,
  compaction: storedSource('compaction'),
  context: storedSource('context'),
  hook: storedSource('hook'),
  session: storedSource('session'),
};

function storedSource(kind: StoredTraceKind) {
  return `SELECT kind, id, span_id, parent_id, turn_id, at, json_object(
        'name', name, 'status', status, 'durationMs', duration_ms, 'stored', attributes)
    FROM trace_events WHERE session_id = ? AND kind = '${kind}'`;
}

interface TraceRow {
  kind: TraceKind;
  id: string | null;
  parentId: string | null;
  turnId: string | null;
  at: number;
  detail: string;
}

function parseObject(source: unknown): Record<string, unknown> | undefined {
  if (typeof source !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(source);
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : undefined;
  } catch {
    return undefined;
  }
}

const label = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
const duration = (value: unknown) => (typeof value === 'number' ? value : null);

function traceEntry(row: TraceRow): TraceEntry {
  const { kind, id, parentId, turnId, at } = row;
  const base = { kind, id, parentId, turnId, at };
  const detail = parseObject(row.detail);
  if (!detail) {
    countDiagnostic('corrupt', kind === 'request' ? 'model_attempts' : 'trace_events');
    return { ...base, name: 'corrupt', status: 'corrupt', durationMs: null, attributes: {} };
  }
  if (kind === 'request') {
    const { model, outcome, durationMs, startedAt: _startedAt, ...attributes } = detail;
    return {
      ...base,
      name: label(model, 'model'),
      status: label(outcome, 'unknown'),
      durationMs: duration(durationMs),
      attributes,
    };
  }
  if (kind === 'tool') {
    const { name, durationMs, ...attributes } = detail;
    return {
      ...base,
      name: label(name, 'tool'),
      status: typeof detail.errorCode === 'string' ? detail.errorCode : 'ok',
      durationMs: duration(durationMs),
      attributes,
    };
  }
  if (kind === 'permission') {
    const { name, status, ...attributes } = detail;
    return {
      ...base,
      name: label(name, 'permission'),
      status: label(status, 'unknown'),
      durationMs: null,
      attributes,
    };
  }
  const stored = parseObject(detail.stored);
  if (!stored) countDiagnostic('corrupt', 'trace_events');
  return {
    ...base,
    name: label(detail.name, kind),
    status: stored ? label(detail.status, 'unknown') : 'corrupt',
    durationMs: duration(detail.durationMs),
    attributes: stored ?? {},
  };
}

export function queryTrace(
  db: Database,
  query: TraceQuery,
): { total: number; entries: TraceEntry[] } {
  const kinds = traceKinds.filter((kind) => !query.kinds || query.kinds.includes(kind));
  if (!kinds.length) return { total: 0, entries: [] };
  const from = `(${traceKinds.map((kind) => sources[kind]).join(' UNION ALL ')})
    WHERE kind IN (${kinds.map(() => '?').join(',')}) ${query.turnId ? 'AND turnId = ?' : ''}`;
  const parameters = [
    ...traceKinds.map(() => query.sessionId),
    ...kinds,
    ...(query.turnId ? [query.turnId] : []),
  ];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM ${from}`).get(...parameters) as {
    total: number;
  };
  const rows = db
    .prepare(
      `SELECT kind, id, parentId, turnId, at, detail FROM ${from}
       ORDER BY at DESC, kind, seq DESC LIMIT ? OFFSET ?`,
    )
    .all(...parameters, query.limit ?? 50, query.offset ?? 0) as TraceRow[];
  return { total, entries: rows.map(traceEntry) };
}
