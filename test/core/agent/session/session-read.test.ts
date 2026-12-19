import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Message } from '@earendil-works/pi-ai';
import type { SessionManager as Manager } from '@earendil-works/pi-coding-agent';

const root = mkdtempSync(join(tmpdir(), 'delion-session-read-'));
const state = vi.hoisted(() => ({ db: null as Database.Database | null }));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => [],
  usableLlmProviders: () => [],
}));
vi.mock('../../../../src/core/agent/environment', () => ({ agentEnvironment: () => ({}) }));

import { loadPi } from '../../../../src/core/agent/pi';
import { preloadPi } from '../../../../src/core/agent/session/store';
import {
  pageTurns,
  sessionTools,
  sessionTurns,
  type SessionTurn,
} from '../../../../src/core/agent/session/session-read';
import { installCoreSchema, provideTestHostPorts } from '../../host-mock';

provideTestHostPorts({ database: () => state.db! });

let SessionManager: typeof Manager;
let clock = 1_000;

const user = (text: string, turnId: string, meta: object = {}): Message => ({
  role: 'user',
  content: `<delion-meta>${JSON.stringify({ turnId, body: text, ...meta })}</delion-meta>\n${text}`,
  timestamp: (clock += 1000),
});
const assistant = (
  text: string,
  stopReason: 'stop' | 'toolUse' | 'aborted' | 'error' = 'stop',
  extra: object = {},
): Message => ({
  role: 'assistant',
  content: [
    { type: 'thinking', thinking: '内部推理' },
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...(stopReason === 'toolUse'
      ? [
          {
            type: 'toolCall' as const,
            id: `call-${clock}`,
            name: 'bash',
            arguments: { command: 'ls' },
          },
        ]
      : []),
  ],
  api: 'openai-completions',
  provider: 'delion',
  model: 'm',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
  timestamp: (clock += 1000),
  ...extra,
});
const toolResult = (toolCallId: string): Message =>
  ({
    role: 'toolResult',
    toolCallId,
    toolName: 'bash',
    content: [{ type: 'text', text: '工具输出不该出现' }],
    isError: false,
    timestamp: (clock += 1000),
  }) as Message;

function toolTurn(manager: Manager, turnId: string, ask: string, answer: string) {
  manager.appendMessage(user(ask, turnId));
  const call = assistant('我先看看目录', 'toolUse');
  manager.appendMessage(call);
  const id = (call.content as { type: string; id?: string }[]).find(
    (block) => block.type === 'toolCall',
  )!.id!;
  manager.appendMessage(toolResult(id));
  return manager.appendMessage(assistant(answer));
}

beforeAll(async () => {
  await preloadPi();
  ({ SessionManager } = await loadPi());
});

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('sessionTurns', () => {
  it('读当前分支原文：跨越多次压缩，不含被编辑重发放弃的分支，只留用户消息与最终回复', () => {
    const manager = SessionManager.inMemory(root);
    const first = toolTurn(manager, 't1', '列出文件', '有 a.md 和 b.md');
    manager.appendCompaction('摘要一', first, 1000);
    toolTurn(manager, 't2', '读 a.md', 'a.md 讲的是复习计划');
    const beforeEdit = manager.appendCompaction('摘要二', null, 1000);
    manager.appendMessage(user('旧的提问', 't3'));
    manager.appendMessage(assistant('旧的回答'));
    manager.branch(beforeEdit);
    manager.appendMessage(user('改过的提问', 't3b'));
    manager.appendMessage(assistant('新的回答'));

    const turns = sessionTurns(manager.getBranch());
    expect(
      turns.map(({ turnId, user, reply, status }) => ({ turnId, user, reply, status })),
    ).toEqual([
      { turnId: 't1', user: '列出文件', reply: '有 a.md 和 b.md', status: 'completed' },
      { turnId: 't2', user: '读 a.md', reply: 'a.md 讲的是复习计划', status: 'completed' },
      { turnId: 't3b', user: '改过的提问', reply: '新的回答', status: 'completed' },
    ]);
    const text = JSON.stringify(turns);
    expect(text).not.toContain('工具输出不该出现');
    expect(text).not.toContain('内部推理');
    expect(text).not.toContain('我先看看目录');
    expect(text).not.toContain('旧的');
  });

  it('如实标出停止、中断与运行中的轮次，没有最终回复时不拿中间文字顶替', () => {
    const manager = SessionManager.inMemory(root);
    manager.appendMessage(user('停下的', 's'));
    manager.appendMessage(assistant('写了一半', 'aborted'));
    manager.appendMessage(user('出错的', 'e'));
    manager.appendMessage(assistant('', 'error', { errorMessage: 'HTTP 401' }));
    manager.appendMessage(user('退出时在调工具', 'x'));
    manager.appendMessage(assistant('先调个工具', 'toolUse'));
    manager.appendMessage(user('正在跑的', 'r'));
    manager.appendMessage(assistant('中间说明', 'toolUse'));

    expect(sessionTurns(manager.getBranch(), 'r')).toMatchObject([
      { turnId: 's', status: 'stopped', reply: null },
      { turnId: 'e', status: 'interrupted', reply: null, error: 'HTTP 401' },
      { turnId: 'x', status: 'interrupted', reply: null },
      { turnId: 'r', status: 'running', reply: null },
    ]);
  });

  it('records a resumed goal round as a new turn when its turnId changes', () => {
    const manager = SessionManager.inMemory(root);
    manager.appendMessage(user('原任务', 'g1'));
    manager.appendMessage(assistant('第一轮结论'));
    manager.appendCustomMessageEntry(
      'delion-goal-round',
      'Continue working toward the active goal.',
      false,
      { turnId: 'g2' },
    );
    manager.appendMessage(assistant('第二轮结论'));

    expect(sessionTurns(manager.getBranch())).toMatchObject([
      { turnId: 'g1', user: '原任务', reply: '第一轮结论', status: 'completed' },
      {
        turnId: 'g2',
        user: 'Continue working toward the active goal.',
        reply: '第二轮结论',
        status: 'completed',
      },
    ]);
  });

  it('插队消息与所在轮共用 turnId，并进同一轮；附件、@ 引用与 # 会话只列名称', () => {
    const manager = SessionManager.inMemory(root);
    manager.appendMessage(
      user('先做 A', 't', {
        attachments: [{ id: 'x', name: '报告.pdf' }],
        sources: [{ key: '/p/a.md', title: '/p/a.md' }],
      }),
    );
    manager.appendMessage(assistant('在做 A'));
    manager.appendMessage(
      user('顺便做 B', 't', {
        images: [{ id: 'i', name: '截图.png' }],
        sessions: [{ id: 's2', title: '期中整理' }],
      }),
    );
    manager.appendMessage(assistant('A 和 B 都做完了'));

    expect(sessionTurns(manager.getBranch())).toEqual([
      {
        turnId: 't',
        at: expect.any(String),
        user: '先做 A\n\n顺便做 B',
        files: ['报告.pdf', '截图.png'],
        references: ['/p/a.md'],
        sessions: ['期中整理'],
        reply: 'A 和 B 都做完了',
        status: 'completed',
      },
    ]);
  });
});

describe('pageTurns', () => {
  const turn = (turnId: string, reply: string): SessionTurn => ({
    turnId,
    at: '',
    user: `问 ${turnId}`,
    reply,
    status: 'completed',
  });
  const turns = ['a', 'b', 'c', 'd', 'e'].map((id) => turn(id, `${id}`.repeat(40)));

  it('默认取最近的若干轮，按时间正序；有更早的轮次时给出续读用的 before', () => {
    expect(pageTurns(turns, { turns: 2 })).toMatchObject({
      turns: [{ turnId: 'd' }, { turnId: 'e' }],
      before: 'd',
    });
    expect(pageTurns(turns, { turns: 2, before: 'd' })).toMatchObject({
      turns: [{ turnId: 'b' }, { turnId: 'c' }],
      before: 'b',
    });
    const last = pageTurns(turns, { turns: 10, before: 'b' });
    expect(last.turns.map(({ turnId }) => turnId)).toEqual(['a']);
    expect(last.before).toBeUndefined();
  });

  it('超出总长度时少取几轮，续读能接上；单轮超长时截断并标出', () => {
    const page = pageTurns(turns, { turns: 10 }, 100);
    expect(page.turns.map(({ turnId }) => turnId)).toEqual(['d', 'e']);
    expect(page.before).toBe('d');
    const next = pageTurns(turns, { turns: 10, before: page.before }, 100);
    expect(next.turns.map(({ turnId }) => turnId)).toEqual(['b', 'c']);
    expect(next.before).toBe('b');

    const huge = turn('h', '长'.repeat(5000));
    const [clipped] = pageTurns([huge], { turns: 1 }, 1000).turns;
    expect(clipped!.truncated).toBe(true);
    expect(clipped!.user).toBe('问 h');
    expect(clipped!.reply!.length).toBeLessThan(1100);
    expect(clipped!.reply).toContain('truncated; 5000 characters total');
  });
});

describe('session_search / session_read', () => {
  it('pages past 100 sessions with equal timestamps and literal title matches', async () => {
    const insert = state.db!.prepare(
      `INSERT INTO sessions (id,project_id,file,title,message_count,created_at,updated_at) VALUES (?,'history','',?,1,'2026-11-01','2026-11-02')`,
    );
    for (let i = 0; i < 105; i++) insert.run('item-' + String(i).padStart(3, '0'), '100%_match');
    insert.run('other', '100X_match');
    const search = { query: '%_', limit: 100 };
    const first = await call('history', 'session_search', search);
    expect(first.sessions).toHaveLength(100);
    expect(first.next).toMatchObject({ sessionId: 'item-005' });
    const second = await call('history', 'session_search', { ...search, cursor: first.next });
    expect(second.sessions.map((entry: { sessionId: string }) => entry.sessionId)).toEqual([
      'item-004',
      'item-003',
      'item-002',
      'item-001',
      'item-000',
    ]);
    expect(second.next).toBeUndefined();
  });
  it('recovers long user and reply fields across Unicode-safe pages in the authorized session', async () => {
    const manager = SessionManager.create(root, join(root, 'sessions'));
    const request = 'x'.repeat(19999) + '\u{1f30d}' + 'more'.repeat(6500);
    const answer = '\u56de'.repeat(20500) + 'done';
    manager.appendMessage(user(request, 'long'));
    manager.appendMessage(assistant(answer));
    state
      .db!.prepare(
        `INSERT INTO sessions (id,project_id,file,title,message_count,created_at,updated_at) VALUES ('long-page','pages',?,'pages',1,'2026-11-01','2026-11-02')`,
      )
      .run(manager.getSessionFile());
    const args = { sessionId: 'long-page', turnId: 'long' };
    for (const [section, original] of Object.entries({ user: request, reply: answer })) {
      let offset = 0;
      let received = '';
      for (let n = 0; n < 4; n++) {
        const page = await call('pages', 'session_read', { ...args, section, offset });
        expect(Buffer.from(page.text).toString()).toBe(page.text);
        received += page.text;
        if (page.nextOffset === undefined) break;
        offset = page.nextOffset;
      }
      expect(received).toBe(original);
    }
    await expect(
      call('pages', 'session_read', { ...args, section: 'user', offset: 20000 }),
    ).rejects.toThrow();
    await expect(call('p1', 'session_read', { ...args, section: 'user' })).rejects.toThrow();
  });
  const tool = (projectId: string | null, name: string) =>
    sessionTools(projectId).find((item) => item.name === name)!;
  const call = async (projectId: string | null, name: string, params: object) =>
    JSON.parse(
      (
        (
          await tool(projectId, name).execute(
            'id',
            params as never,
            undefined,
            undefined,
            {} as never,
          )
        ).content[0] as { text: string }
      ).text,
    );

  beforeAll(() => {
    state.db = new Database(':memory:');
    state.db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, cwd TEXT, file TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '新对话', title_temporary INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        provider_id TEXT, model TEXT, effort TEXT, parent_id TEXT);
    `);
    installCoreSchema(state.db);
    const manager = SessionManager.create(root, join(root, 'sessions'));
    manager.appendMessage(user('复习哪些章节', 't1'));
    manager.appendMessage(assistant('第三到第五章'));
    const insert = state.db.prepare(
      `INSERT INTO sessions (id, project_id, file, title, message_count, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    insert.run('s1', 'p1', manager.getSessionFile(), '复习计划', 0, '2026-11-01', '2026-11-03');
    insert.run('s2', 'p1', '', '复习归档', 1, '2026-11-01', '2026-11-04');
    insert.run('s3', 'p2', '', '复习别的项目', 0, '2026-11-01', '2026-11-05');
    insert.run('s4', 'p1', '', '期中整理', 0, '2026-11-01', '2026-11-02');
  });

  it('只在当前项目内按标题查找，不含归档会话，不带正文', async () => {
    expect(await call('p1', 'session_search', { query: '复习' })).toEqual([
      { sessionId: 's1', title: '复习计划', updatedAt: '2026-11-03', running: false },
    ]);
    expect(
      (await call('p1', 'session_search', {})).map(
        ({ sessionId }: { sessionId: string }) => sessionId,
      ),
    ).toEqual(['s1', 's4']);
  });

  it('读本项目未归档的会话；归档、其他项目的会话与混用两种模式都拒绝', async () => {
    expect(await call('p1', 'session_read', { sessionId: 's1' })).toMatchObject({
      sessionId: 's1',
      title: '复习计划',
      turns: [{ turnId: 't1', user: '复习哪些章节', reply: '第三到第五章', status: 'completed' }],
    });
    await expect(call('p1', 'session_read', { sessionId: 's2' })).rejects.toThrow('archived');
    await expect(call('p1', 'session_read', { sessionId: 's3' })).rejects.toThrow('archived');
    await expect(
      call('p1', 'session_read', { sessionId: 's1', turnId: 't1', turns: 2 }),
    ).rejects.toThrow('cannot be combined with');
  });

  it('记录过的运行结果优先于从消息形态推断', async () => {
    const manager = SessionManager.create(root, join(root, 'sessions'));
    manager.appendMessage(user('继续', 't9'));
    manager.appendMessage(assistant('进行中'));
    state
      .db!.prepare(
        `INSERT INTO sessions (id, project_id, file, title, message_count, archived, created_at, updated_at)
         VALUES ('s9', 'p1', ?, '中断的会话', 1, 0, '2026-11-01', '2026-11-06')`,
      )
      .run(manager.getSessionFile());
    state
      .db!.prepare(
        `INSERT INTO agent_turns (session_id, turn_id, state, updated_at, error)
         VALUES ('s9', 't9', 'failed', ?, '模型不可用')`,
      )
      .run(new Date().toISOString());
    expect(await call('p1', 'session_read', { sessionId: 's9' })).toMatchObject({
      turns: [{ turnId: 't9', status: 'interrupted', error: '模型不可用' }],
    });
  });

  it('等待用户回答的轮次读成 waiting_input', async () => {
    const manager = SessionManager.create(root, join(root, 'sessions'));
    manager.appendMessage(user('选哪个', 't10'));
    manager.appendMessage(assistant('', 'toolUse'));
    state
      .db!.prepare(
        `INSERT INTO sessions (id, project_id, file, title, message_count, archived, created_at, updated_at)
         VALUES ('s10', 'p1', ?, '等待回答', 1, 0, '2026-11-01', '2026-11-07')`,
      )
      .run(manager.getSessionFile());
    state
      .db!.prepare(
        `INSERT INTO agent_turns (session_id, turn_id, state, updated_at)
         VALUES ('s10', 't10', 'waiting_input', ?)`,
      )
      .run(new Date().toISOString());
    expect(await call('p1', 'session_read', { sessionId: 's10' })).toMatchObject({
      turns: [{ turnId: 't10', status: 'waiting_input', reply: null }],
    });
  });
  it('locates previous requests and replies across authorized branch pages and resumes from a literal match', async () => {
    const manager = SessionManager.create(root, join(root, 'sessions'));
    const query = '100%_[';
    const globe = String.fromCodePoint(0x1f30d);
    const request = globe.repeat(11000) + 'a' + query + 'x'.repeat(400) + query + 'tail';
    manager.appendMessage(user('first ' + query, 'older'));
    manager.appendMessage(assistant('done'));
    manager.appendMessage(user('unrelated', 'skip'));
    manager.appendMessage(assistant('other'));
    manager.appendMessage(user(request, 'latest'));
    manager.appendMessage(assistant('reply ' + query));
    state
      .db!.prepare(
        `INSERT INTO sessions (id,project_id,file,title,message_count,created_at,updated_at) VALUES ('search-body','authorized',?,'turns',3,'2026-11-01','2026-11-02')`,
      )
      .run(manager.getSessionFile());
    const args = { sessionId: 'search-body', query };
    const page = await call('authorized', 'session_read', { ...args, turns: 1 });
    expect(page.results).toHaveLength(1);
    const [hit] = page.results;
    expect(hit.turnId).toBe('latest');
    expect(hit.matches.map((match: { section: string }) => match.section)).toEqual([
      'user',
      'reply',
    ]);
    const [first] = hit.matches;
    expect(first.offset).toBe(request.indexOf(query));
    expect(first.excerpt.isWellFormed()).toBe(true);
    const next = await call('authorized', 'session_read', {
      ...args,
      section: 'user',
      turnId: hit.turnId,
      offset: first.nextMatchOffset,
    });
    expect(next.offset).toBe(request.lastIndexOf(query));
    const raw = await call('authorized', 'session_read', {
      sessionId: args.sessionId,
      section: 'user',
      turnId: hit.turnId,
      offset: next.offset,
    });
    expect(raw.text).toBe(query + 'tail');
    const earlier = await call('authorized', 'session_read', { ...args, before: page.before });
    expect(earlier.results).toMatchObject([{ turnId: 'older' }]);
    expect(earlier.before).toBeUndefined();
    await expect(call('other', 'session_read', args)).rejects.toThrow();
    await expect(
      call('authorized', 'session_read', { ...args, before: 'not-in-branch' }),
    ).rejects.toThrow();
  });
  it('resolves current against its bound session and checks project scope on every original-text page', async () => {
    const manager = SessionManager.create(root, join(root, 'sessions'));
    const source = (String.fromCodePoint(0x1f30d) + String.fromCodePoint(0x8bfb) + '\n"').repeat(
      1500,
    );
    manager.appendMessage(user(source, 'current-turn'));
    manager.appendMessage(assistant('answer'));
    state
      .db!.prepare(
        `INSERT INTO sessions (id,project_id,file,title,message_count,created_at,updated_at) VALUES ('current-source','bound',?,'current test',1,'2026-11-01','2026-11-02')`,
      )
      .run(manager.getSessionFile());
    const read = async (project: string, offset: number) => {
      const tool = sessionTools(project, 'current-source').find(
        (tool) => tool.name === 'session_read',
      )!;
      const result = await tool.execute(
        'read',
        { sessionId: 'current', turnId: 'current-turn', section: 'user', offset } as never,
        undefined,
        undefined,
        { model: { contextWindow: 4096 } } as never,
      );
      const block = result.content[0]!;
      if (block.type !== 'text') throw Error('missing text');
      expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(4096);
      return JSON.parse(block.text) as { text: string; nextOffset?: number; sessionId: string };
    };
    let received = '';
    for (let i = 0; i < 10; i++) {
      const page = await read('bound', received.length);
      expect(page.sessionId).toBe('current-source');
      expect(page.text.isWellFormed()).toBe(true);
      received += page.text;
      if (page.nextOffset === undefined) break;
      expect(page.nextOffset).toBe(received.length);
    }
    expect(received).toBe(source);
    await expect(read('unauthorized', 0)).rejects.toThrow();
  });
});
