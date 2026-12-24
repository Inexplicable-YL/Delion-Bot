import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import yauzl from 'yauzl';
import { retentionAreas } from '../../../../src/core/agent/diagnostics/areas';
import { bundleLimits, createBundle } from '../../../../src/core/agent/diagnostics/bundle';
import {
  bundlePath,
  deleteBundle,
  listBundles,
} from '../../../../src/core/agent/diagnostics/bundle-store';
import { selfCheck } from '../../../../src/core/agent/diagnostics/self-check';
import {
  countDiagnostic,
  reportWriteFailure,
  resetCounters,
} from '../../../../src/core/data/diagnostics/health';
import { dayMs, sweepStorage } from '../../../../src/core/data/diagnostics/retention';
import {
  startDiagnostics,
  type DiagnosticsRuntime,
  type MigrationStatus,
} from '../../../../src/core/data/diagnostics/runtime';
import { taskOutputDirectory } from '../../../../src/core/agent/tasks/tasks';
import { recordTrace } from '../../../../src/core/data/diagnostics/trace';
import { installCoreSchema, provideTestHostPorts } from '../../host-mock';

const secret = 'sk-' + 'c'.repeat(32);
const question = 'What is my private question?';
let root: string;
let db: Database.Database;
let runtime: DiagnosticsRuntime;
let migrations: MigrationStatus;

const line = (value: object) => JSON.stringify(value) + '\n';
const sessionFile = (name: string) => join(root, 'pi', 'sessions', `${name}.jsonl`);

function addSession(id: string, content: string) {
  writeFileSync(sessionFile(id), content);
  db.prepare(
    "INSERT INTO sessions (id, title, file, created_at, updated_at) VALUES (?, 'Secret title', ?, '', '')",
  ).run(id, sessionFile(id));
}

const header = line({ type: 'session', version: 3, id: 'x', timestamp: '', cwd: '/work' });
const user = line({
  type: 'message',
  id: 'a',
  parentId: null,
  timestamp: '',
  message: { role: 'user', content: question },
});

async function unzip(name: string) {
  const files = new Map<string, string>();
  const zip = await yauzl.openPromise(bundlePath(name));
  for await (const entry of zip.eachEntry()) {
    const content = await buffer(await zip.openReadStreamPromise(entry));
    files.set(entry.fileName, content.toString('utf8'));
  }
  return files;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-bundle-'));
  mkdirSync(join(root, 'pi', 'sessions'), { recursive: true });
  db = new Database(join(root, 'nisyro.db'));
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec('CREATE TABLE workspace_entries (id TEXT PRIMARY KEY)');
  installCoreSchema(db);
  provideTestHostPorts({ database: () => db, paths: { userData: () => root } });
  resetCounters(db);
  migrations = { applied: 3, expected: 3, missing: [], unknown: [], lastAppliedAt: null };
  runtime = startDiagnostics({
    userData: root,
    host: { version: '9.9.9', versions: { node: 'test' }, migrations: () => migrations },
    output: { error: () => {}, warn: () => {} },
  });
  addSession('session-one', header + user);
});

afterEach(() => {
  runtime.stop();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('diagnostic bundle', () => {
  const fill = () => {
    runtime.log.write('error', 'model', 'request-failed', {
      message: `key ${secret} rejected by https://gateway.test/v1`,
      error: new Error("ENOENT: open 'C:\\Clients\\plan.docx'"),
      sessionId: 'session-one',
      turnId: 'turn-one',
    });
    runtime.crashes.record({
      kind: 'renderer-error',
      error: new Error(`crashed with ${secret}`),
      sessionId: 'session-one',
    });
    db.prepare(
      `INSERT INTO tool_audit (session_id, trace_id, tool_call_id, tool_name, started_at,
        duration_ms, child_count, permission) VALUES (?, 'x', 'call-one', ?, ?, 5, 0, 'allowed')`,
    ).run('session-one', 'mcp__client__lookup', Date.now());
    recordTrace(() => db, {
      sessionId: 'session-one',
      turnId: 'turn-one',
      kind: 'context',
      name: 'budget',
      status: 'low',
    });
  };

  it('contains a verifiable manifest and no conversation, secret, path or raw identifier', async () => {
    fill();
    const result = await createBundle({ level: 'extended', days: 3 });
    const files = await unzip(result.name);
    const everything = [...files.values()].join('\n');
    for (const hidden of [
      secret,
      question,
      'Secret title',
      'gateway.test',
      'plan.docx',
      'session-one',
      'turn-one',
      'call-one',
      'mcp__client__lookup',
    ])
      expect(everything).not.toContain(hidden);

    const manifest = JSON.parse(files.get('manifest.json')!);
    expect(manifest).toMatchObject({ level: 'extended', uploaded: false, omitted: [] });
    expect(manifest.files.map(({ path }: { path: string }) => path).sort()).toEqual(
      [...files.keys()].filter((path) => path !== 'manifest.json').sort(),
    );
    for (const { path, sha256 } of manifest.files)
      expect(createHash('sha256').update(files.get(path)!).digest('hex')).toBe(sha256);
    expect(result.redactions).toBeGreaterThan(0);
    expect(
      createHash('sha256')
        .update(await readFile(bundlePath(result.name)))
        .digest('hex'),
    ).toBe(result.sha256);
  });

  it('leaves out host names, paths with spaces, model names and the previous run', async () => {
    runtime.stop();
    writeFileSync(
      runtime.paths.marker,
      JSON.stringify({ run: 'previous-run', pid: 987_654, startedAt: '', version: '9.9.8' }),
    );
    runtime = startDiagnostics({
      userData: root,
      host: { version: '9.9.9', versions: {}, migrations: () => migrations },
      output: { error: () => {}, warn: () => {} },
    });
    runtime.log.write('warn', 'console', 'warn', {
      message:
        'build01.acme-corp.internal lost while reading C:\\Work\\Acme Merger\\secret plan.docx',
    });
    recordTrace(() => db, {
      sessionId: 'session-one',
      kind: 'compaction',
      name: 'auto',
      status: 'completed',
      attributes: { model: 'client-model', targetModel: 'client-target', tokensBefore: 12 },
    });
    const { name } = await createBundle({ level: 'extended', days: 3 });
    const everything = [...(await unzip(name)).values()].join('\n');
    for (const hidden of [
      'acme-corp',
      'Merger',
      'client-model',
      'client-target',
      'previous-run',
      '987654',
    ])
      expect(everything).not.toContain(hidden);
    expect(everything).toContain('unclean-exit');
    expect(everything).toContain('"tokensBefore": 12');
  });

  it('uses the same alias for one session in logs, integrity results and timelines', async () => {
    fill();
    const files = await unzip((await createBundle({ level: 'extended', days: 3 })).name);
    const [item] = JSON.parse(files.get('sessions.json')!).items;
    expect(item).toMatchObject({ session: 'session-1', status: 'ok' });
    expect(files.get('log.jsonl')).toContain('"sessionId":"session-1"');
    expect(JSON.parse(files.get('timeline/session-1.json')!).entries).toHaveLength(2);
  });

  it('leaves out text at the minimal level and says so', async () => {
    fill();
    const files = await unzip((await createBundle({ level: 'minimal', days: 3 })).name);
    expect(files.has('log.jsonl')).toBe(false);
    expect(files.has('crashes.jsonl')).toBe(false);
    expect(JSON.parse(files.get('manifest.json')!).omitted).toContainEqual({
      path: 'log.jsonl',
      tier: 'redacted-text',
      reason: 'privacy-level',
    });
  });

  it('keeps the newest log records within the size limit', async () => {
    for (let index = 0; index < 200; index++)
      runtime.log.write('error', 'app', `event-${index}`, { message: 'x'.repeat(200) });
    const result = await createBundle(
      { level: 'standard', days: 3 },
      { ...bundleLimits, fileBytes: 8 * 1024 },
    );
    const files = await unzip(result.name);
    const log = files.get('log.jsonl')!;
    expect(Buffer.byteLength(log)).toBeLessThanOrEqual(8 * 1024);
    expect(log).toContain('event-199');
    expect(log).not.toContain('event-0"');
    const entry = JSON.parse(files.get('manifest.json')!).files.find(
      ({ path }: { path: string }) => path === 'log.jsonl',
    );
    expect(entry.truncated).toBe(true);
  });

  it('stops at the file count and total size limits', async () => {
    fill();
    const byCount = await createBundle(
      { level: 'extended', days: 3 },
      { ...bundleLimits, files: 4 },
    );
    expect(byCount.files).toBe(4);
    expect(byCount.omitted).toBeGreaterThan(0);
    const bySize = await createBundle(
      { level: 'extended', days: 3 },
      { ...bundleLimits, totalBytes: 3000 },
    );
    const manifest = JSON.parse((await unzip(bySize.name)).get('manifest.json')!);
    expect(
      manifest.files.reduce((sum: number, { bytes }: { bytes: number }) => sum + bytes, 0),
    ).toBeLessThanOrEqual(3000);
    expect(manifest.omitted).toContainEqual(expect.objectContaining({ reason: 'size-limit' }));
  });

  it('keeps five bundles, rejects foreign names and leaves no partial file on failure', async () => {
    for (let index = 0; index < 6; index++) await createBundle({ level: 'minimal', days: 1 });
    expect(listBundles()).toHaveLength(5);
    expect(() => bundlePath('../../nisyro.db')).toThrow();
    expect(() => deleteBundle('../../nisyro.db')).toThrow();
    expect(existsSync(join(root, 'nisyro.db'))).toBe(true);

    const directory = runtime.paths.bundles;
    rmSync(directory, { recursive: true });
    writeFileSync(directory, '');
    await expect(createBundle({ level: 'minimal', days: 1 })).rejects.toThrow();
  });
});

describe('self-check', () => {
  it('is healthy on a new profile and counts what it verified', async () => {
    const health = await selfCheck({ deep: true });
    expect(health).toMatchObject({
      status: 'ok',
      database: { checked: true, problems: [] },
      migrations: { applied: 3, expected: 3 },
      sessions: { total: 1, checked: 1, ok: 1 },
      log: { enabled: true },
    });
  });

  it('shows recent write failures, corrupt records and damaged sessions', async () => {
    reportWriteFailure('tool_audit', Object.assign(new Error('full'), { code: 'SQLITE_FULL' }));
    countDiagnostic('corrupt', 'model_attempts', 2);
    addSession('torn', header + user + '{"type"');
    const health = await selfCheck({ deep: true });
    expect(health.status).toBe('warning');
    expect(health.writes).toMatchObject({ status: 'warning', failures: 1, corrupt: 2 });
    expect(health.counters).toContainEqual(
      expect.objectContaining({ area: 'tool_audit', lastCode: 'SQLITE_FULL' }),
    );
    expect(health.sessions).toMatchObject({ status: 'warning', damaged: 1, ok: 1 });
  });

  it('reports missing migrations and missing session files as problems', async () => {
    migrations = { ...migrations, applied: 2, missing: ['core/20261224-local-diagnostics'] };
    rmSync(sessionFile('session-one'));
    const health = await selfCheck({ deep: true });
    expect(health.status).toBe('error');
    expect(health.migrations.status).toBe('error');
    expect(health.sessions).toMatchObject({ status: 'error', missing: 1 });
  });

  it('keeps working when a table is unusable', async () => {
    db.exec('DROP TABLE trace_events; DROP TABLE diagnostic_counters;');
    const health = await selfCheck();
    expect(health.tables.find(({ name }) => name === 'trace_events')?.rows).toBe(0);
    expect(health.database.status).toBe('ok');
  });
});

describe('storage cleanup', () => {
  it('removes orphaned task output and stale temporary files, and keeps files in use', () => {
    const now = Date.now();
    const old = (now - 31 * dayMs) / 1000;
    const output = taskOutputDirectory('session-one');
    mkdirSync(output, { recursive: true });
    const place = (path: string, seconds = old) => {
      writeFileSync(path, 'data');
      utimesSync(path, seconds, seconds);
      return path;
    };
    const orphan = place(join(output, 'orphan.log'));
    const recent = place(join(output, 'recent.log'), now / 1000);
    const known = place(join(output, 'known.log'));
    db.prepare(
      `INSERT INTO agent_tasks (session_id, task_id, kind, label, status, started_at, log_path)
       VALUES ('session-one', 't', 'bash', 'l', 'running', ?, ?)`,
    ).run(now, known);
    const uuid = '11111111-2222-4333-8444-555555555555';
    const stale = place(`${sessionFile('session-one')}.${uuid}.tmp`);
    const active = place(`${sessionFile('session-two')}.${uuid}.tmp`, now / 1000);

    sweepStorage(() => db, retentionAreas, now);
    expect([orphan, stale].filter((path) => existsSync(path))).toEqual([]);
    expect(
      [recent, known, active, sessionFile('session-one')].every((path) => existsSync(path)),
    ).toBe(true);
    expect(readdirSync(output).sort()).toEqual(['known.log', 'recent.log']);
  });
});
