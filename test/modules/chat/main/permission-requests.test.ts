import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installCoreSchema, provideTestHostPorts } from '../../../core/host-mock';
import {
  decidePermissionRequest,
  permissionActivity,
  permissionGrants,
  permissionRequests,
  requestChatPermission,
  revokePermissionGrant,
} from '../../../../src/modules/chat/main/permission-requests';
import { toolAudit } from '../../../../src/core/agent/tools/tool-audit';
import { auditWriter } from '../../../../src/core/data/diagnostics/audit-writer';
import { TraceScope } from '../../../../src/core/data/diagnostics/trace';
import { registerSessionNotices } from '../../../../src/modules/chat/main/session-notices';
import { notificationState } from '../../../../src/modules/notifications/main/store';
import { notificationsSchema } from '../../../../src/modules/notifications/data/schema';

registerSessionNotices();

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  installCoreSchema(db);
  for (const table of notificationsSchema.tables) db.exec(table);
  provideTestHostPorts({ database: () => db });
});

const session = (projectId: string | null) => {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO sessions (id, project_id, file, created_at, updated_at) VALUES (?, ?, '', '', '')",
  ).run(id, projectId);
  return id;
};

const ask = (sessionId: string, keys: string[], capability: 'command' | 'file' = 'command') =>
  requestChatPermission(
    sessionId,
    {
      capability,
      kind: 'operation',
      title: '运行受限命令',
      fields: [{ label: '参数', value: 'sensitive input' }],
      grant: { keys, label: '运行命令' },
    },
    new AbortController().signal,
  );

describe('审批请求', () => {
  it('仅展示当前会话需要解释的决策，优先报告实际沙箱拒绝', () => {
    const id = session(null);
    const add =
      db.prepare(`INSERT INTO tool_audit (session_id, trace_id, tool_call_id, tool_name, started_at, duration_ms, child_count, permission, error_code)
      VALUES (?, 'trace', ?, 'command', ?, 10, 0, ?, ?)`);
    add.run(id, 'one', 1, 'model', null);
    add.run(id, 'two', 2, 'grant', null);
    add.run(id, 'three', 3, 'approved', 'SANDBOX_DENIED');
    add.run(id, 'four', 4, 'allowed', null);
    add.run(session(null), 'other', 5, 'blocked', null);
    expect(permissionActivity(id)).toEqual([
      { id: expect.any(Number), at: 3, tool: 'command', source: 'sandbox' },
      { id: expect.any(Number), at: 2, tool: 'command', source: 'grant' },
      { id: expect.any(Number), at: 1, tool: 'command', source: 'model' },
    ]);
  });

  it('项目中的会话授权只合并本会话的同类请求，撤销后需要再次询问', async () => {
    const projectId = randomUUID();
    const sessionId = session(projectId);
    const other = session(projectId);
    const pending = [ask(sessionId, ['build']), ask(sessionId, ['build'])];
    const different = ask(other, ['build']);
    const decide = (id: string, decision: 'session' | 'once' | 'deny') =>
      decidePermissionRequest({ sessionId: id, id: permissionRequests(id)[0]!.id, decision });
    expect(decide(sessionId, 'session')).toBe(true);
    await expect(Promise.all(pending)).resolves.toEqual([{ approved: true }, { approved: true }]);
    await expect(ask(sessionId, ['build'])).resolves.toEqual({ approved: true });
    expect(permissionRequests(other)).toHaveLength(1);
    expect(permissionGrants(other)).toEqual([]);
    expect(permissionGrants(sessionId)).toMatchObject([{ scope: 'session', key: 'build' }]);
    expect(revokePermissionGrant({ sessionId, scope: 'session', key: 'build' })).toBe(true);
    const next = ask(sessionId, ['build']);
    decide(sessionId, 'deny');
    decide(other, 'once');
    await expect(next).resolves.toMatchObject({ approved: false });
    await expect(different).resolves.toMatchObject({ approved: true });
  });
  it('把同一会话的一批审批记成一条通知，全部处理后标为已读', async () => {
    const sessionId = session(null);
    const first = ask(sessionId, ['git status']);
    const second = ask(sessionId, ['git diff']);
    expect(notificationState()).toMatchObject({
      unreadCount: 1,
      items: [
        {
          source: 'chat',
          titleKey: 'chat.need_your_approval',
          target: { page: 'chat', projectId: null, sessionId },
        },
      ],
    });
    const [one, two] = permissionRequests(sessionId);
    decidePermissionRequest({ sessionId, id: one!.id, decision: 'once' });
    await first;
    expect(notificationState().unreadCount).toBe(1);
    decidePermissionRequest({ sessionId, id: two!.id, decision: 'deny' });
    await second;
    await vi.waitFor(() => expect(notificationState().unreadCount).toBe(0));
  });

  it('只接受所属会话对同一条请求的一次决定', async () => {
    const sessionId = session(null);
    const requested = requestChatPermission(
      sessionId,
      { capability: 'full', kind: 'full', title: 'Approve', fields: [] },
      new AbortController().signal,
    );
    const [request] = permissionRequests(sessionId);
    expect(request?.kind).toBe('full');
    const id = request!.id;
    expect(decidePermissionRequest({ sessionId: randomUUID(), id, decision: 'once' })).toBe(false);
    expect(decidePermissionRequest({ sessionId, id, decision: 'always' })).toBe(false);
    expect(decidePermissionRequest({ sessionId, id, decision: 'directory' })).toBe(false);
    expect(decidePermissionRequest({ sessionId, id, decision: 'once' })).toBe(true);
    expect(decidePermissionRequest({ sessionId, id, decision: 'once' })).toBe(false);
    await expect(requested).resolves.toEqual({ approved: true });
    expect(
      db.prepare('SELECT capability, decision, scope FROM permission_decisions').all(),
    ).toEqual([{ capability: 'full', decision: 'once', scope: 'once' }]);
  });

  it('审批记录关联到轮次和工具调用，拒绝记录写入失败时不改变结果并在恢复后补写', async () => {
    const sessionId = session(null);
    const audit = toolAudit(sessionId, () => db, new TraceScope(sessionId, () => 'turn'));
    audit.observe({
      type: 'tool_execution_start',
      toolCallId: 'call',
      toolName: 'command',
      args: {},
    });
    const requested = audit.execute('call', () => ask(sessionId, ['rm']))!;
    const [request] = permissionRequests(sessionId);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    provideTestHostPorts({
      database: () => {
        throw Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' });
      },
    });
    decidePermissionRequest({ sessionId, id: request!.id, decision: 'deny' });
    await expect(requested).resolves.toMatchObject({ approved: false, reason: 'rejected' });
    provideTestHostPorts({ database: () => db });
    auditWriter.flush();
    error.mockRestore();
    expect(
      db.prepare('SELECT decision, turn_id, tool_call_id FROM permission_decisions').all(),
    ).toEqual([{ decision: 'deny', turn_id: 'turn', tool_call_id: 'call' }]);
  });

  it('取消操作后立即撤回审批', async () => {
    const sessionId = session(null);
    const cancellation = new AbortController();
    const requested = requestChatPermission(
      sessionId,
      { capability: 'tool', kind: 'operation', title: 'Approve', fields: [] },
      cancellation.signal,
    );
    const [request] = permissionRequests(sessionId);
    cancellation.abort();
    expect(permissionRequests(sessionId)).toEqual([]);
    expect(decidePermissionRequest({ sessionId, id: request!.id, decision: 'once' })).toBe(false);
    await expect(requested).resolves.toEqual({ approved: false, reason: 'cancelled' });
    expect(db.prepare('SELECT capability, decision FROM permission_decisions').get()).toEqual({
      capability: 'tool',
      decision: 'cancelled',
    });
  });

  it('拒绝时把说明交回 Agent', async () => {
    const sessionId = session(null);
    const requested = ask(sessionId, ['command:grep']);
    const [request] = permissionRequests(sessionId);
    decidePermissionRequest({ sessionId, id: request!.id, decision: 'deny', note: '改用 sed' });
    await expect(requested).resolves.toEqual({
      approved: false,
      reason: 'rejected',
      note: '改用 sed',
    });
    const logged = db
      .prepare('SELECT * FROM permission_decisions WHERE request_id = ?')
      .get(request!.id);
    expect(logged).toMatchObject({ capability: 'command', decision: 'deny', scope: 'session' });
    expect(JSON.stringify(logged)).not.toMatch(/改用 sed|sensitive input|command:grep/);
  });
});

describe('始终允许', () => {
  it('项目授权保存失败时拒绝执行并保留其他待审批请求', async () => {
    using _log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const projectId = randomUUID();
    const owner = session(projectId);
    const sibling = session(projectId);
    const first = ask(owner, ['write:/project/report'], 'file');
    const waiting = ask(sibling, ['write:/project/report'], 'file');
    const [request] = permissionRequests(owner);
    db.exec(`
      CREATE TRIGGER reject_grant BEFORE INSERT ON workspace_settings
      BEGIN SELECT RAISE(ABORT, 'read-only grant store'); END;
    `);

    expect(decidePermissionRequest({ sessionId: owner, id: request!.id, decision: 'always' })).toBe(
      true,
    );
    await expect(first).resolves.toEqual({ approved: false, reason: 'unavailable' });
    expect(permissionGrants(owner)).toEqual([]);
    expect(db.prepare('SELECT decision FROM permission_decisions').all()).toEqual([]);
    const [remaining] = permissionRequests(sibling);
    decidePermissionRequest({ sessionId: sibling, id: remaining!.id, decision: 'deny' });
    await expect(waiting).resolves.toEqual({ approved: false, reason: 'rejected' });
  });

  it('保存目录授权后放行同目录请求，只记录用户作出的决定', async () => {
    const projectId = randomUUID();
    const owner = session(projectId);
    const sibling = session(projectId);
    const write = (sessionId: string, directory: string, name: string) =>
      requestChatPermission(
        sessionId,
        {
          capability: 'file',
          kind: 'operation',
          title: '写入文件',
          fields: [],
          grant: {
            label: name,
            keys: [`write:${directory}/${name}`],
            directory: { label: directory, key: `write-directory:${directory}` },
          },
        },
        new AbortController().signal,
      );
    const first = write(owner, '/project/reports', 'a.txt');
    const waiting = write(sibling, '/project/reports', 'b.txt');
    const childDirectory = write(sibling, '/project/reports/weekly', 'c.txt');
    const [request] = permissionRequests(owner);
    expect(request?.grant).toMatchObject({ scope: 'project', directoryLabel: '/project/reports' });
    expect(
      decidePermissionRequest({ sessionId: owner, id: request!.id, decision: 'directory' }),
    ).toBe(true);

    await expect(first).resolves.toEqual({ approved: true });
    await expect(waiting).resolves.toEqual({ approved: true });
    await expect(write(session(projectId), '/project/reports', 'd.txt')).resolves.toEqual({
      approved: true,
    });
    expect(permissionRequests(sibling)).toHaveLength(1);
    const [remaining] = permissionRequests(sibling);
    decidePermissionRequest({ sessionId: sibling, id: remaining!.id, decision: 'deny' });
    await expect(childDirectory).resolves.toEqual({ approved: false, reason: 'rejected' });
    const log = db
      .prepare(
        "SELECT decision, grant_fingerprints FROM permission_decisions WHERE decision IN ('directory', 'grant') ORDER BY rowid",
      )
      .all();
    expect(log).toEqual([
      {
        decision: 'directory',
        grant_fingerprints: JSON.stringify([
          createHash('sha256').update('write-directory:/project/reports').digest('hex'),
        ]),
      },
    ]);
  });

  it('普通聊天只在本会话内免审批，且要覆盖全部程序', async () => {
    const sessionId = session(null);
    const first = ask(sessionId, ['command:grep', 'command:wc']);
    const [request] = permissionRequests(sessionId);
    expect(request?.grant).toEqual({ label: '运行命令', scope: 'session' });
    decidePermissionRequest({ sessionId, id: request!.id, decision: 'always' });
    await expect(first).resolves.toEqual({ approved: true });

    await expect(ask(sessionId, ['command:wc'])).resolves.toEqual({ approved: true });
    void ask(sessionId, ['command:grep', 'command:rm']);
    expect(permissionRequests(sessionId)).toHaveLength(1);
    void ask(session(null), ['command:grep']);
    expect(db.prepare('SELECT COUNT(*) AS count FROM workspace_settings').get()).toEqual({
      count: 0,
    });
  });

  it('项目聊天的授权保存到项目，并放行同项目其他会话里等待中的同类请求', async () => {
    const projectId = randomUUID();
    const sessionId = session(projectId);
    const sibling = session(projectId);
    const first = ask(sessionId, ['file:/project/a.txt:write'], 'file');
    const waiting = ask(sibling, ['file:/project/a.txt:write'], 'file');
    const differentFile = ask(sibling, ['file:/project/b.txt:write'], 'file');
    const [request] = permissionRequests(sessionId);
    expect(request?.grant?.scope).toBe('project');
    decidePermissionRequest({ sessionId, id: request!.id, decision: 'always' });
    await expect(first).resolves.toEqual({ approved: true });
    await expect(waiting).resolves.toEqual({ approved: true });
    const next = session(projectId);
    await expect(ask(next, ['file:/project/a.txt:write'], 'file')).resolves.toEqual({
      approved: true,
    });
    expect(
      db
        .prepare(
          'SELECT session_id, project_id, capability, decision, scope FROM permission_decisions ORDER BY rowid',
        )
        .all(),
    ).toEqual([
      {
        session_id: sessionId,
        project_id: projectId,
        capability: 'file',
        decision: 'always',
        scope: 'project',
      },
    ]);
    const [remaining] = permissionRequests(sibling);
    expect(remaining).toBeDefined();
    decidePermissionRequest({ sessionId: sibling, id: remaining!.id, decision: 'deny' });
    await expect(differentFile).resolves.toEqual({ approved: false, reason: 'rejected' });

    const other = session(randomUUID());
    void ask(other, ['file:/project/a.txt:write'], 'file');
    expect(permissionRequests(other)).toHaveLength(1);
  });

  it('保存的授权可以列出并撤销', async () => {
    const sessionId = session(null);
    const projected = ask(sessionId, ['command:grep']);
    const [request] = permissionRequests(sessionId);
    decidePermissionRequest({ sessionId, id: request!.id, decision: 'always' });
    await expect(projected).resolves.toEqual({ approved: true });
    expect(permissionGrants(sessionId)).toEqual([
      { scope: 'session', key: 'command:grep', label: '运行命令' },
    ]);
    expect(revokePermissionGrant({ sessionId, scope: 'session', key: 'command:grep' })).toBe(true);
    expect(permissionGrants(sessionId)).toEqual([]);
    expect(revokePermissionGrant({ sessionId, scope: 'session', key: 'command:grep' })).toBe(false);
  });
});
