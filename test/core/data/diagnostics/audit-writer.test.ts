import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditWriter } from '../../../../src/core/data/diagnostics/audit-writer';
import { counters, resetCounters } from '../../../../src/core/data/diagnostics/health';
import { installCoreSchema } from '../../host-mock';

let db: Database.Database;
let writer: AuditWriter;
let blocked: string | undefined;

const write = (id: string, session = 's1') =>
  writer.write({
    area: 'trace_events',
    database: () => {
      if (blocked) throw Object.assign(new Error(blocked), { code: blocked });
      return db;
    },
    sql: `INSERT INTO trace_events (session_id, span_id, kind, name, status, at, attributes)
      VALUES (?, ?, 'context', 'budget', 'low', 1, '{}')`,
    params: [session, id],
  });
const stored = () =>
  (db.prepare('SELECT span_id FROM trace_events ORDER BY id').all() as { span_id: string }[]).map(
    ({ span_id }) => span_id,
  );
const count = (kind: string) =>
  counters(db).total.find((item) => item.kind === kind && item.area === 'trace_events')?.count ?? 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = new Database(':memory:');
  db.exec('CREATE TABLE workspace_entries (id TEXT PRIMARY KEY)');
  installCoreSchema(db);
  db.pragma('foreign_keys = ON');
  db.exec("INSERT INTO sessions (id, file, created_at, updated_at) VALUES ('s1', '', '', '')");
  resetCounters(db);
  writer = new AuditWriter();
  blocked = undefined;
});

afterEach(() => {
  writer.close();
  db.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AuditWriter', () => {
  it('keeps failed writes in order and stores them once the database recovers', () => {
    blocked = 'SQLITE_BUSY';
    expect(write('a')).toBe(false);
    expect(write('b')).toBe(false);
    expect(writer.pending).toBe(2);
    blocked = undefined;
    vi.advanceTimersByTime(300);
    expect(stored()).toEqual(['a', 'b']);
    expect(write('c')).toBe(true);
    expect(stored()).toEqual(['a', 'b', 'c']);
    expect(count('write-failure')).toBe(1);
    expect(count('dropped')).toBe(0);
  });

  it('survives a burst during an outage without giving up early', () => {
    blocked = 'SQLITE_BUSY';
    for (let index = 0; index < 50; index++) write(String(index));
    blocked = undefined;
    expect(writer.flush()).toBe(0);
    expect(stored()).toHaveLength(50);
  });

  it('drops the oldest writes beyond the queue limit and counts them', () => {
    blocked = 'SQLITE_FULL';
    for (let index = 0; index < 260; index++) write(String(index));
    expect(writer.pending).toBe(256);
    blocked = undefined;
    writer.flush();
    expect(stored()[0]).toBe('4');
    expect(count('dropped')).toBe(4);
  });

  it('gives up after repeated scheduled retries and counts the loss', () => {
    blocked = 'SQLITE_READONLY';
    write('a');
    vi.advanceTimersByTime(10 * 60_000);
    expect(writer.pending).toBe(0);
    blocked = undefined;
    expect(count('dropped')).toBe(1);
    expect(stored()).toEqual([]);
  });

  it('ignores records of a session that no longer exists', () => {
    expect(write('a', 'deleted')).toBe(false);
    expect(writer.pending).toBe(0);
    expect(count('write-failure')).toBe(0);
  });

  it('counts what is still waiting at shutdown', () => {
    blocked = 'SQLITE_BUSY';
    write('a');
    writer.close();
    blocked = undefined;
    expect(count('dropped')).toBe(1);
  });
});
