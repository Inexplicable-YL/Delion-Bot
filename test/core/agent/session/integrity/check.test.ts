import Database from 'better-sqlite3';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkpointSession,
  forgetSession,
  storedIntegrity,
  verifySessionFile,
} from '../../../../../src/core/agent/session/integrity/check';
import {
  backupLimits,
  backupSession,
  deleteSessionBackups,
  sessionBackups,
  sweepSessionBackups,
} from '../../../../../src/core/agent/session/integrity/backups';
import { auditSessions } from '../../../../../src/core/agent/session/integrity/audit';
import {
  INVALID_ENTRY,
  ORPHAN_RESULT,
} from '../../../../../src/core/agent/session/integrity/inspect';
import { readRepairNotices } from '../../../../../src/core/agent/session/integrity/notice';
import { counters, resetCounters } from '../../../../../src/core/data/diagnostics/health';
import { queryTrace } from '../../../../../src/core/data/diagnostics/trace';
import { installCoreSchema, provideTestHostPorts } from '../../../host-mock';

const ID = '11111111-2222-4333-8444-555555555555';
let root: string;
let file: string;
let db: Database.Database;

const line = (value: object) => JSON.stringify(value) + '\n';
const header = line({
  type: 'session',
  version: 3,
  id: 'pi-session',
  timestamp: '2026-01-01T00:00:00.000Z',
  cwd: '/work',
});
const message = (id: string, parentId: string | null, body: object) =>
  line({ type: 'message', id, parentId, timestamp: '2026-01-01T00:00:00.000Z', message: body });
const user = (id: string, parentId: string | null, text: string) =>
  message(id, parentId, { role: 'user', content: text, timestamp: 1 });
const call = (id: string, parentId: string | null, callId: string) =>
  message(id, parentId, {
    role: 'assistant',
    content: [{ type: 'toolCall', id: callId, name: 'read', arguments: {} }],
    stopReason: 'toolUse',
    timestamp: 2,
  });
const result = (id: string, parentId: string | null, callId: string) =>
  message(id, parentId, {
    role: 'toolResult',
    toolCallId: callId,
    toolName: 'read',
    content: [{ type: 'text', text: 'done' }],
    isError: false,
    timestamp: 3,
  });

const open = (source: 'open' | 'resume' = 'open') =>
  verifySessionFile({ sessionId: ID, file, source, cwd: '/work' });
const branch = () => SessionManager.open(file).getBranch();
const texts = () =>
  branch().flatMap((entry) =>
    entry.type === 'message' && entry.message.role === 'user' ? [entry.message.content] : [],
  );
const count = (kind: string, area: string) =>
  counters(db).total.find((item) => item.kind === kind && item.area === area)?.count ?? 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-integrity-'));
  file = join(root, '2026-01-01T00-00-00-000Z_pi-session.jsonl');
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE workspace_entries (id TEXT PRIMARY KEY)');
  installCoreSchema(db);
  db.prepare(
    "INSERT INTO sessions (id, file, created_at, updated_at) VALUES (?, ?, '2026', '2026')",
  ).run(ID, file);
  provideTestHostPorts({ database: () => db, paths: { userData: () => root } });
  resetCounters(db);
});

afterEach(() => {
  forgetSession(ID);
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('session file repair', () => {
  it('repairs a torn last line with a backup and trace but no chat notice', () => {
    const intact = header + user('a', null, 'first') + user('b', 'a', 'second');
    const torn = intact + user('c', 'b', 'never finished').slice(0, 40);
    writeFileSync(file, torn);

    expect(open()).toMatchObject({ status: 'repaired', issues: { 'truncated-tail': 1 } });

    expect(readFileSync(file, 'utf8').startsWith(intact)).toBe(true);
    expect(texts()).toEqual(['first', 'second']);
    const [backup] = sessionBackups();
    expect(readFileSync(backup!.path, 'utf8')).toBe(torn);
    expect(readRepairNotices(branch())).toEqual([]);
    expect(count('repaired', 'session_files')).toBe(1);
    expect(queryTrace(db, { sessionId: ID, kinds: ['session'] }).entries).toMatchObject([
      { name: 'open', status: 'repaired', attributes: { 'truncated-tail': 1 } },
    ]);
  });

  it('still reports other damage when the last line is also torn', () => {
    writeFileSync(file, header + user('a', null, 'first') + 'broken\n{"type"');
    expect(open()?.issues).toEqual({ 'malformed-line': 1, 'truncated-tail': 1 });
    const notices = readRepairNotices(branch());
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text.match(/^- /gm)).toHaveLength(1);
  });

  it('reconnects history that Pi would lose behind an unreadable middle line', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        user('b', 'a', 'lost').replace('"message"', '"mess') +
        user('c', 'b', 'third'),
    );
    expect(texts()).toEqual(['third']);

    expect(open()?.issues).toEqual({ 'malformed-line': 1, 'missing-parent': 1 });
    expect(texts()).toEqual(['first', 'third']);
  });

  it('keeps an abandoned branch out of the conversation when a line is lost', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        user('b', 'a', 'abandoned') +
        user('c', 'b', 'also abandoned') +
        user('d', 'a', 'lost').replace('"timestamp"', '"times') +
        user('e', 'd', 'continued'),
    );
    expect(open()?.issues).toEqual({ 'malformed-line': 1, 'missing-parent': 1 });
    expect(texts()).toEqual(['first', 'continued']);
  });

  it('stays on the branch that was being written when the last line is torn', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        user('b', 'a', 'abandoned') +
        user('c', 'a', 'never finished').slice(0, 60),
    );
    expect(open()?.issues).toEqual({ 'truncated-tail': 1 });
    expect(texts()).toEqual(['first']);
  });

  it('keeps compacted history reachable when its first kept entry is lost', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'summarized') +
        user('b', 'a', 'lost').replace('"timestamp"', '"times') +
        user('c', 'b', 'kept') +
        line({
          type: 'compaction',
          id: 'd',
          parentId: 'c',
          timestamp: '',
          summary: 'earlier',
          firstKeptEntryId: 'b',
          tokensBefore: 10,
        }),
    );
    open();
    expect(JSON.stringify(SessionManager.open(file).buildSessionContext().messages)).toContain(
      '"kept"',
    );
  });

  it('accepts the messages without content that Pi accepts', () => {
    const content =
      header +
      user('a', null, 'first') +
      message('b', 'a', { role: 'assistant', content: null, stopReason: 'stop', timestamp: 2 }) +
      message('c', 'b', { role: 'user', timestamp: 3 }) +
      call('d', 'c', 'call-1') +
      message('e', 'd', { role: 'toolResult', toolCallId: 'call-1', toolName: 'read' });
    writeFileSync(file, content);
    expect(open()).toMatchObject({ status: 'ok', issues: {} });
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('moves an unusable message out of the context and keeps its content', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        message('b', 'a', { role: 'assistant', content: 'not a list' }) +
        user('c', 'b', 'next'),
    );
    expect(open()?.issues).toEqual({ 'invalid-entry': 1 });
    expect(texts()).toEqual(['first', 'next']);
    expect(
      branch().find((entry) => entry.type === 'custom' && entry.customType === INVALID_ENTRY),
    ).toMatchObject({ id: 'b', data: { message: { content: 'not a list' } } });
  });

  it('repairs an older file once and accepts the version Pi writes afterwards', () => {
    writeFileSync(
      file,
      header.replace('"version":3', '"version":2') + user('a', null, 'first') + '{"type":"mess',
    );
    expect(open()).toMatchObject({ status: 'repaired' });
    expect(texts()).toEqual(['first']);
    expect(readFileSync(file, 'utf8')).toContain('"version":3');
    expect(open()).toMatchObject({ status: 'repaired', issues: {} });
    expect(sessionBackups()).toHaveLength(1);
  });

  it('checks a large file with many broken links without rescanning it for each one', () => {
    let content = header;
    for (let index = 0; index < 5000; index++)
      content += user(`e${index}`, `gone${index}`, 'x'.repeat(1000));
    writeFileSync(file, content);
    const started = performance.now();
    expect(open()?.issues).toEqual({ 'missing-parent': 5000 });
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('recovers a record glued to a torn write', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        user('b', 'a', 'torn').slice(0, 30) +
        user('c', 'a', 'complete'),
    );
    open();
    expect(texts()).toEqual(['first', 'complete']);
  });

  it('moves a tool result without a call out of the context and keeps its content', () => {
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        result('b', 'a', 'call-without-owner') +
        user('c', 'b', 'next'),
    );
    expect(open()?.issues).toEqual({ 'orphan-tool-result': 1 });
    expect(texts()).toEqual(['first', 'next']);
    expect(
      branch().some((entry) => entry.type === 'message' && entry.message.role === 'toolResult'),
    ).toBe(false);
    expect(
      branch().find((entry) => entry.type === 'custom' && entry.customType === ORPHAN_RESULT),
    ).toMatchObject({ data: { toolCallId: 'call-without-owner' } });
  });

  it('breaks parent loops that would hang the session reader', () => {
    writeFileSync(
      file,
      header + user('a', 'c', 'first') + user('b', 'a', 'second') + user('c', 'b', 'third'),
    );
    expect(open()?.issues).toEqual({ 'parent-cycle': 1 });
    expect(texts()).toEqual(['first', 'second', 'third']);
  });

  it('drops repeated records and renumbers different records that share an ID', () => {
    const second = user('b', 'a', 'second');
    writeFileSync(
      file,
      header +
        user('a', null, 'first') +
        second +
        second +
        user('b', 'b', 'other') +
        user('d', 'b', 'last'),
    );
    expect(open()?.issues).toEqual({ 'duplicate-id': 2 });
    expect(texts()).toEqual(['first', 'second', 'other', 'last']);
  });

  it('rebuilds a missing header', () => {
    writeFileSync(file, user('a', null, 'first') + user('b', 'a', 'second'));
    expect(open()?.issues).toEqual({ 'missing-header': 1 });
    expect(texts()).toEqual(['first', 'second']);
    expect(SessionManager.open(file).getHeader()).toMatchObject({ id: 'pi-session', cwd: '/work' });
  });

  it('reports interrupted tool calls without rewriting the file', () => {
    const content = header + user('a', null, 'first') + call('b', 'a', 'call-1');
    writeFileSync(file, content);
    expect(open()).toMatchObject({ status: 'interrupted', issues: { 'dangling-tool-call': 1 } });
    expect(readFileSync(file, 'utf8')).toBe(content);
    expect(sessionBackups()).toEqual([]);
  });

  it('leaves the damaged file alone when no backup can be written, then repairs it later', () => {
    const blocked = join(root, 'diagnostics');
    writeFileSync(blocked, '');
    const content = header + user('a', null, 'first') + '{"type":';
    writeFileSync(file, content);
    expect(open()).toMatchObject({ status: 'damaged', repairedAt: null });
    expect(readFileSync(file, 'utf8')).toBe(content);
    expect(count('write-failure', 'session_repair')).toBe(1);

    rmSync(blocked);
    expect(open()).toMatchObject({ status: 'repaired' });
  });

  it('refuses a file without any recoverable record', () => {
    writeFileSync(file, '\0'.repeat(64));
    expect(() => open()).toThrow(/无法读取会话记录/);
    expect(readFileSync(file, 'utf8')).toBe('\0'.repeat(64));
  });
});

describe('verified history', () => {
  const start = () => {
    writeFileSync(file, header + user('a', null, 'first') + user('b', 'a', 'second'));
    checkpointSession(ID, file);
  };

  it('extends the checksum as the session grows and accepts appended records', () => {
    start();
    const before = storedIntegrity(ID, file)!;
    appendFileSync(file, user('c', 'b', 'third'));
    checkpointSession(ID, file);
    const incremental = storedIntegrity(ID, file)!;
    expect(incremental).toMatchObject({ status: 'ok', entries: 3 });
    expect(incremental.sha256).not.toBe(before.sha256);

    forgetSession(ID);
    checkpointSession(ID, file);
    expect(storedIntegrity(ID, file)!.sha256).toBe(incremental.sha256);
    appendFileSync(file, user('d', 'c', 'after a crash'));
    expect(open()).toMatchObject({ status: 'ok', entries: 4 });
  });

  it('detects valid JSON that changed after it was verified', () => {
    start();
    writeFileSync(file, readFileSync(file, 'utf8').replace('first', 'FIRST'));
    expect(open()).toMatchObject({ status: 'damaged', issues: { 'history-changed': 1 } });
    expect(readRepairNotices(branch())).toHaveLength(1);

    checkpointSession(ID, file);
    expect(open()).toMatchObject({ status: 'damaged', issues: { 'history-changed': 1 } });
    expect(count('corrupt', 'session_files')).toBe(1);
  });

  it('does not trust a file that another program changed while it was being checked', () => {
    writeFileSync(file, header + user('a', null, 'first'));
    let changed = false;
    provideTestHostPorts({
      database: () => {
        if (!changed) appendFileSync(file, '{"type":"message","id":"b"');
        changed = true;
        return db;
      },
      paths: { userData: () => root },
    });
    expect(open()).toMatchObject({ status: 'ok', issues: {} });
    expect(open()).toMatchObject({ status: 'repaired', issues: { 'truncated-tail': 1 } });
  });

  it('detects verified history that disappeared at a line boundary', () => {
    start();
    truncateSync(file, Buffer.byteLength(header + user('a', null, 'first')));
    expect(open()?.issues).toEqual({ 'history-shortened': 1 });
  });

  it('reports a verified file that was emptied or deleted instead of an empty conversation', () => {
    start();
    writeFileSync(file, '');
    expect(() => open()).toThrow(/无法读取会话记录/);
    rmSync(file);
    expect(() => open()).toThrow(/无法读取会话记录/);
    expect(count('corrupt', 'session_files')).toBe(1);
  });

  it('counts a failed checksum write and keeps the session usable', () => {
    db.exec('DROP TABLE session_integrity');
    start();
    expect(count('write-failure', 'session_integrity')).toBe(1);
    expect(open()).toMatchObject({ status: 'ok' });
  });

  it('audits every session without changing files', async () => {
    start();
    const torn = join(root, 'torn.jsonl');
    writeFileSync(torn, header + user('a', null, 'first') + '{"type"');
    const add = db.prepare(
      "INSERT INTO sessions (id, file, created_at, updated_at) VALUES (?, ?, '2026', '2025')",
    );
    add.run('torn', torn);
    add.run('gone', join(root, 'gone.jsonl'));
    const { items, total } = await auditSessions();
    expect(total).toBe(3);
    expect(items.map(({ sessionId, status }) => [sessionId, status])).toEqual([
      [ID, 'ok'],
      ['torn', 'damaged'],
      ['gone', 'missing'],
    ]);
    expect(readFileSync(torn, 'utf8').endsWith('{"type"')).toBe(true);

    const limited = await auditSessions({ sessions: 2, totalBytes: 1, fileBytes: 1 });
    expect(limited).toMatchObject({ total: 3, skipped: 3 });
  });
});

describe('session backups', () => {
  it('keeps the newest backups within the limit and removes expired ones', () => {
    mkdirSync(join(root, 'diagnostics'), { recursive: true });
    const now = Date.now();
    for (let index = 0; index < backupLimits.files + 3; index++)
      backupSession(ID, file, Buffer.from(String(index)), now + index);
    expect(sessionBackups()).toHaveLength(backupLimits.files);

    sweepSessionBackups(now + (backupLimits.days + 1) * 24 * 60 * 60_000);
    expect(sessionBackups()).toEqual([]);
  });

  it('reuses the backup of an unchanged file', () => {
    const first = backupSession(ID, file, Buffer.from('damaged'), 1);
    expect(backupSession(ID, file, Buffer.from('damaged'), 2)).toBe(first);
    expect(backupSession('other', file, Buffer.from('damaged'), 3)).not.toBe(first);
    expect(sessionBackups()).toHaveLength(2);
  });

  it('keeps the only backup of a session when another one needs many or a huge one', () => {
    const now = Date.now();
    const only = backupSession('other', file, Buffer.from('only copy'), now);
    for (let index = 0; index < backupLimits.files + 3; index++)
      backupSession(ID, file, Buffer.from(String(index)), now + index);
    const huge = backupSession(ID, file, Buffer.from('huge'), now);
    truncateSync(join(root, 'diagnostics', 'session-backups', huge), backupLimits.totalBytes + 1);
    sweepSessionBackups(now);
    expect(sessionBackups().map(({ name }) => name)).toEqual(expect.arrayContaining([only, huge]));
  });

  it('removes the backups of a deleted session only', () => {
    backupSession(ID, file, Buffer.from('a'), 1);
    const other = backupSession('other', file, Buffer.from('b'), 2);
    deleteSessionBackups(ID);
    expect(sessionBackups().map(({ name }) => name)).toEqual([other]);
    expect(existsSync(join(root, 'diagnostics', 'session-backups', other))).toBe(true);
  });
});
