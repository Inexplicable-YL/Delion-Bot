import { channel } from 'node:diagnostics_channel';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { counters, resetCounters } from '../../../../src/core/data/diagnostics/health';
import { queryTrace, recordTrace } from '../../../../src/core/data/diagnostics/trace';
import { startTraceRecorder } from '../../../../src/core/data/diagnostics/trace-recorder';
import { auditLimits } from '../../../../src/core/data/schema';
import { installCoreSchema } from '../../host-mock';

let db: Database.Database;
let stop: () => void;

const publish = (name: string, message: object) => channel(name).publish(message);
const trace = (kinds?: Parameters<typeof queryTrace>[1]['kinds']) =>
  queryTrace(db, { sessionId: 's1', ...(kinds && { kinds }) }).entries;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE workspace_entries (id TEXT PRIMARY KEY)');
  installCoreSchema(db);
  db.pragma('foreign_keys = ON');
  db.exec("INSERT INTO sessions (id, file, created_at, updated_at) VALUES ('s1', '', '', '')");
  resetCounters(db);
  stop = startTraceRecorder(() => db);
});

afterEach(() => {
  stop();
  db.close();
});

describe('trace recorder', () => {
  it('stores compaction outcomes without the provider error text', () => {
    const attempt = {
      id: 'compaction-1',
      sessionId: 's1',
      turnId: 't1',
      reason: 'threshold',
      outcome: 'failed',
      failureCode: 'provider',
      error: 'Request body: private question',
      beforeTokens: 900,
      startedAt: 10,
      durationMs: 5,
    };
    publish('nisyro.agent.context.compaction', { type: 'begin', attempt });
    publish('nisyro.agent.context.compaction', { type: 'fail', attempt });
    expect(trace()).toEqual([
      expect.objectContaining({
        kind: 'compaction',
        id: 'compaction-1',
        turnId: 't1',
        status: 'failed',
        durationMs: 5,
        attributes: { failureCode: 'provider', beforeTokens: 900 },
      }),
    ]);
    expect(JSON.stringify(db.prepare('SELECT * FROM trace_events').all())).not.toContain('private');
  });

  it('links hooks to their tool call and keeps only known fields', () => {
    publish('nisyro.hook.event', {
      eventId: 'event-1',
      sessionId: 's1',
      toolUseId: 'call-1',
      event: 'PreToolUse',
      status: 'blocked',
      executed: 1,
      duration: 3,
      input: 'private input',
    });
    publish('nisyro.hook.event', { sessionId: 's1', event: 'PreToolUse', executed: 0, errors: 0 });
    const entries = trace(['hook']);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ parentId: 'call-1', name: 'PreToolUse', status: 'blocked' });
    expect(entries[0]!.attributes).toEqual({ executed: 1 });
  });

  it('ignores events without a session and stops after unsubscribing', () => {
    publish('nisyro.agent.context.budget', { risk: 'low', tokens: 1 });
    stop();
    publish('nisyro.agent.context.budget', { sessionId: 's1', risk: 'low', tokens: 1 });
    expect(trace()).toEqual([]);
  });
});

describe('trace query', () => {
  const event = (name: string, at: number, turnId = 't1') =>
    recordTrace(() => db, { sessionId: 's1', turnId, kind: 'context', name, status: 'low', at });

  it('joins requests, tools, approvals and events in one timeline', () => {
    db.exec(`
      INSERT INTO model_attempts (session_id, metrics, turn_id, attempt_id, created_at)
        VALUES ('s1', '{"model":"m","outcome":"completed","durationMs":4}', 't1', 'request-1', 100);
      INSERT INTO tool_audit (session_id, trace_id, tool_call_id, tool_name, started_at, duration_ms,
          child_count, permission, turn_id, attempt_id)
        VALUES ('s1', 'x', 'call-1', 'read', 200, 2, 0, 'allowed', 't1', 'request-1');
      INSERT INTO permission_decisions (request_id, session_id, capability, title, decision, scope,
          grant_fingerprints, decided_at, turn_id, tool_call_id)
        VALUES ('approval-1', 's1', 'file', 'Private title', 'once', 'once', '["f"]',
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 't1', 'call-1');
    `);
    event('budget', 300);
    const entries = trace();
    expect(entries.map(({ kind, id, parentId }) => [kind, id, parentId])).toEqual([
      ['permission', 'approval-1', 'call-1'],
      ['context', expect.any(String), null],
      ['tool', 'call-1', 'request-1'],
      ['request', 'request-1', null],
    ]);
    expect(JSON.stringify(entries)).not.toContain('Private title');
  });

  it('filters by turn and kind and pages from newest to oldest', () => {
    for (let index = 0; index < 5; index++) event(`e${index}`, index);
    event('other', 9, 't2');
    const page = queryTrace(db, { sessionId: 's1', turnId: 't1', limit: 2, offset: 1 });
    expect(page.total).toBe(5);
    expect(page.entries.map(({ name }) => name)).toEqual(['e3', 'e2']);
    expect(queryTrace(db, { sessionId: 's1', kinds: ['tool'] }).total).toBe(0);
  });

  it('shows damaged rows as damaged instead of failing', () => {
    db.exec("INSERT INTO model_attempts (session_id, metrics) VALUES ('s1', '{broken')");
    event('kept', 1);
    db.exec("UPDATE trace_events SET attributes = '[1'");
    expect(trace().map(({ status }) => status)).toEqual(['corrupt', 'corrupt']);
    expect(counters(db).total.filter(({ kind }) => kind === 'corrupt')).toHaveLength(2);
  });

  it('bounds the size of one event', () => {
    recordTrace(() => db, {
      sessionId: 's1',
      kind: 'context',
      name: 'large',
      status: 'low',
      attributes: {
        tokens: 5,
        ...Object.fromEntries(Array.from({ length: 40 }, (_, key) => [`k${key}`, 'v'.repeat(250)])),
      },
    });
    expect(trace()[0]!.attributes).toEqual({ tokens: 5, truncated: true });
  });
});

describe('table limits', () => {
  it('keeps the newest records of each session and counts the removed ones', () => {
    const limit = auditLimits.trace_events.session;
    db.exec("INSERT INTO sessions (id, file, created_at, updated_at) VALUES ('s2', '', '', '')");
    db.exec(`
      INSERT INTO trace_events (session_id, span_id, kind, name, status, at, attributes)
        VALUES ('s2', 'other', 'context', 'n', 's', 0, '{}');
      WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < ${limit + 3})
      INSERT INTO trace_events (session_id, span_id, kind, name, status, at, attributes)
        SELECT 's1', id, 'context', 'n', 's', id, '{}' FROM ids;
    `);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS rows, MIN(at) AS first FROM trace_events WHERE session_id='s1'",
        )
        .get(),
    ).toEqual({ rows: limit, first: 4 });
    expect(queryTrace(db, { sessionId: 's2' }).total).toBe(1);
    expect(counters(db).total).toContainEqual(
      expect.objectContaining({ kind: 'truncated', area: 'trace_events', count: 3 }),
    );
  });

  it('refuses more queued inputs than the limit instead of dropping one', () => {
    const fill = (from: number, to: number) =>
      db.exec(`
        WITH RECURSIVE ids(id) AS (SELECT ${from} UNION ALL SELECT id + 1 FROM ids WHERE id < ${to})
        INSERT INTO agent_inputs (session_id, input_id, payload, created_at)
          SELECT 's1', id, '{}', '' FROM ids`);
    fill(1, auditLimits.agent_inputs.session);
    expect(() => fill(5000, 5000)).toThrow(/Too many queued inputs/);
  });
});
