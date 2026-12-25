import Database from 'better-sqlite3';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSession,
  AgentSessionEvent,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';

const bashCall = vi.hoisted(() => ({ toolName: 'bash', toolCallId: 'call-1', input: {} }));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  root: '',
  configured: false,
  messages: [] as AgentMessage[],
  prompts: [] as string[],
  onPrompt: null as (() => void | Promise<void>) | null,
  listeners: new Set<(event: AgentSessionEvent) => void>(),
  sessionStats: null as Pick<
    ReturnType<AgentSession['getSessionStats']>,
    'contextUsage' | 'tokens'
  > | null,
  tools: [] as ToolDefinition[],
  opened: 0,
  disposed: 0,
  compacting: false,
  compact: null as ((instructions?: string) => Promise<unknown>) | null,
  compactCalls: [] as (string | undefined)[],
  contextTokens: null as number | null,
  providers: [] as StoredLlmProvider[],
  modelSwitches: [] as string[],
  beforeTool: undefined as ((call: typeof bashCall) => Promise<string | undefined>) | undefined,
}));
vi.mock('electron', () => ({ app: { getPath: () => state.root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.configured ? state.providers : []),
  usableLlmProviders: () =>
    state.configured ? state.providers.filter(({ enabled }) => enabled) : [],
}));
vi.mock('../../../../src/core/agent/pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  resolveModel: async ({ model }: { model: string }) => ({
    model: {
      id: model,
      name: model === 'm' ? 'Opus 5.5' : model,
      maxTokens: 8192,
      contextWindow: 1_000_000,
    },
    thinking: 'off',
  }),
  summarizeSessionTitle: vi.fn(async () => ''),
  openPiSession: async (input: {
    selection: { model: string };
    customTools: ToolDefinition[];
    beforeTool?: (call: typeof bashCall) => Promise<string | undefined>;
  }) => {
    state.beforeTool = input.beforeTool;
    state.tools = input.customTools;
    let modelId = input.selection.model;
    const getBranch = () =>
      state.messages.map((message, index) => ({ type: 'message', id: `e${index}`, message }));
    return {
      agent: { peekQueuedMessages: () => [] },
      settingsManager: { applyOverrides: vi.fn() },
      get model() {
        return {
          id: modelId,
          provider: 'openai',
          api: 'openai-completions',
          contextWindow: 1_000_000,
          maxTokens: 8192,
        };
      },
      setModel: async ({ id }: { id: string }) => {
        modelId = id;
        state.modelSwitches.push(id);
      },
      setThinkingLevel: () => {},
      opened: ++state.opened,
      subscribe: (listener: (event: AgentSessionEvent) => void) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      state: { streamingMessage: null },
      get messages() {
        return state.messages;
      },
      sessionManager: {
        getHeader: () => null,
        appendCustomEntry: vi.fn(),
        getBranch,
        getLeafEntry: () => getBranch().at(-1),
        appendMessage: (message: AgentMessage) => {
          state.messages.push(message);
        },
        buildSessionProjection: () => ({
          entries: getBranch().map((sourceEntry) => ({
            sourceEntry,
            messages: [sourceEntry.message],
          })),
        }),
      },
      get isCompacting() {
        return state.compacting;
      },
      getSessionStats: () => state.sessionStats ?? { contextUsage: null },
      getContextUsage: () => ({ tokens: state.contextTokens, contextWindow: 1_000_000 }),
      dispose: () => {
        state.disposed++;
      },
      compact: async (instructions?: string) => {
        state.compactCalls.push(instructions);
        return state.compact?.(instructions);
      },
      abort: async () => {},
      clearQueue: () => ({ steering: [], followUp: [] }),
      getSteeringMessages: () => [],
      prompt: async (text: string) => {
        state.prompts.push(text);
        const message = { role: 'user' as const, content: text, timestamp: Date.now() };
        for (const listener of state.listeners) listener({ type: 'message_end', message });
        state.messages.push(message);
        await state.onPrompt?.();
      },
    };
  },
}));
vi.mock('../../../../src/core/agent/prompt/review-prompt', () => ({
  reviewPrompt: async (_meta: unknown, args: string) => {
    if (args) throw new Error(`找不到分支「${args}」`);
    return 'Review the current code changes.';
  },
}));
vi.mock('../../../../src/core/agent/environment', () => ({
  agentEnvironment: () => ({
    sessionOptions: async () => ({ customTools: [] }),
  }),
}));
vi.mock('../../../../src/core/agent/tasks/tasks', async (importOriginal) => ({
  taskControls: (await importOriginal<typeof import('../../../../src/core/agent/tasks/tasks')>())
    .taskControls,
  taskOutputDirectory: (
    await importOriginal<typeof import('../../../../src/core/agent/tasks/tasks')>()
  ).taskOutputDirectory,
  runningTasks: () => [],
  stopAllTasks: () => {},
  stopSessionTasks: () => {},
  disposeSessionTasks: async () => {},
}));
import {
  newSession,
  openSession,
  deleteSession,
  moveSession,
  runSessionCommand,
  runLocalSessionCommand,
  setSessionModel,
} from '../../../../src/core/agent/session/commands';
import {
  listSessionTurnChanges,
  readSessionTurnFileChange,
} from '../../../../src/core/agent/session/files';
import {
  projectMessages,
  contextUsageView,
  encodeMeta,
} from '../../../../src/core/agent/session/projection';
import { askSession, invalidateSessions, cancelRun } from '../../../../src/core/agent/session/run';
import {
  listSessions,
  readPermissionMode,
  sessionShell,
  writePermissionMode,
} from '../../../../src/core/agent/session/store';
import { readChatAttachment, stageChatMedia } from '../../../../src/core/agent/files/media';
import { loadPi, summarizeSessionTitle } from '../../../../src/core/agent/pi';
import * as chatFiles from '../../../../src/core/agent/files/chat-files';
import { removeWorkspaceEntry } from '../../../../src/modules/workspace';
import { projectsPort } from '../../../../src/modules/remotes';
import { installCoreSchema, provideTestHostPorts } from '../../host-mock';
import { tempRoot } from '../../host';
import { registerDocumentReader } from '../../../../src/core/capabilities/documents';

const shareOf = (privateDirectory: string) =>
  join(dirname(dirname(privateDirectory)), 'chat-share', basename(privateDirectory));

registerDocumentReader({
  skill: 'document-reading',
  dependency: () => ({ status: 'ready' }),
  verify: async () => {},
  prepare: async () => {
    throw new Error('用例不准备文档');
  },
});

beforeEach(() => {
  vi.mocked(summarizeSessionTitle).mockClear();
  state.configured = false;
  state.messages = [];
  state.prompts = [];
  state.onPrompt = null;
  state.listeners.clear();
  state.sessionStats = null;
  state.opened = 0;
  state.disposed = 0;
  state.compacting = false;
  state.compact = null;
  state.compactCalls = [];
  state.contextTokens = null;
  state.providers = [
    {
      id: 'p1',
      name: 'test',
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'k',
      models: ['m', 'm2'],
      piProvider: null,
      enabled: true,
    },
  ];
  state.modelSwitches = [];
  state.root = tempRoot('nisyro-session-');
  provideTestHostPorts({
    paths: {
      userData: () => state.root,
      documents: () => state.root,
      storage: () => join(state.root, 'Nisyro'),
    },
    database: () => state.db!,
    projects: projectsPort,
  });
  state.db = new Database(':memory:');
  state.db.pragma('foreign_keys = ON');
  state.db.exec(`
    CREATE TABLE workspace_entries (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL,
      kind TEXT NOT NULL, local_path TEXT, remote_id TEXT,
      updated_at TEXT NOT NULL);
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE remotes (id TEXT PRIMARY KEY, label TEXT NOT NULL, host TEXT NOT NULL,
      port INTEGER, key_path TEXT, created_at TEXT NOT NULL);
  `);
  installCoreSchema(state.db);
});

it('复用空白会话时应用默认模型和权限，保留手选项，关闭标题生成时使用首条消息', async () => {
  state.configured = true;
  const id = (await newSession(null)).sessionId!;
  state.db!.prepare("INSERT INTO workspace_settings VALUES ('session-preferences', ?)").run(
    JSON.stringify({
      defaultModel: { providerId: 'p1', model: 'm2' },
      permission: 'approval',
      shell: 'powershell',
      generateTitle: false,
    }),
  );
  expect(await newSession(null)).toMatchObject({
    sessionId: id,
    model: 'm2',
    permissionMode: 'approval',
  });
  await setSessionModel(id, 'p1', 'm');
  writePermissionMode(id, 'plan');
  expect(await newSession(null)).toMatchObject({
    sessionId: id,
    model: 'm',
    permissionMode: 'plan',
  });
  await askSession(id, { text: '分析文档', attachments: [], context: [], comments: [] });
  expect(listSessions(null, '')[0]?.title).toBe('分析文档');
  expect(summarizeSessionTitle).not.toHaveBeenCalled();
  expect(sessionShell(id)).toBe('auto');
  expect(sessionShell((await newSession(null)).sessionId!)).toBe('powershell');
});

afterEach(() => {
  vi.restoreAllMocks();
  invalidateSessions();
  state.db?.close();
  rmSync(state.root, { recursive: true, force: true });
});

it.each([false, true])('移除项目会删除名下全部会话与条目行 (remote=%s)', async (remote) => {
  const id = crypto.randomUUID();
  const directory = remote ? '/remote/course' : join(state.root, 'project');
  if (!remote) mkdirSync(directory);
  const remoteId = remote ? crypto.randomUUID() : null;
  if (remoteId)
    state
      .db!.prepare("INSERT INTO remotes VALUES (?, 'gpu', 'root@10.0.0.5', NULL, NULL, 'x')")
      .run(remoteId);
  state
    .db!.prepare(
      'INSERT INTO workspace_entries (id, name, kind, local_path, remote_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, 'project', 'project', directory, remoteId, 'now');
  const chat = await newSession(id);
  state
    .db!.prepare(
      'INSERT INTO sessions (id, project_id, file, archived, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
    )
    .run(crypto.randomUUID(), id, '', 'now', 'now');
  await removeWorkspaceEntry(id);
  expect(state.db!.prepare('SELECT count(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  expect(state.db!.prepare('SELECT count(*) AS n FROM workspace_entries').get()).toEqual({
    n: 0,
  });
  expect(() => openSession(chat.sessionId!)).toThrow();
});

it('真实 ask 生命周期冻结文件变化并将 turnId 持久化到消息元数据', async () => {
  state.configured = true;
  const chat = await newSession(null);
  const path = join(shareOf(chat.cwd!), 'output.txt');
  writeFileSync(path, 'before');
  state.onPrompt = async () => {
    await state.beforeTool?.(bashCall);
    writeFileSync(path, 'after');
  };
  const response = await askSession(chat.sessionId!, {
    text: '生成文件',
    attachments: [],
    context: [],
    comments: [],
  });
  const turns = await listSessionTurnChanges(chat.sessionId!);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({
    state: 'complete',
    runStatus: 'completed',
    files: [{ path: join(shareOf(chat.cwd!), 'output.txt'), status: 'modified' }],
  });
  expect(response.messages[0]?.turnId).toBe(turns[0]!.turnId);
  expect(
    await readSessionTurnFileChange(
      chat.sessionId!,
      turns[0]!.turnId,
      join(shareOf(chat.cwd!), 'output.txt'),
    ),
  ).toMatchObject({ before: 'before', after: 'after' });
});

it('prompt 失败仍冻结此前的文件修改，不吞掉原始错误', async () => {
  state.configured = true;
  const chat = await newSession(null);
  state.onPrompt = async () => {
    await state.beforeTool?.(bashCall);
    writeFileSync(join(shareOf(chat.cwd!), 'partial.txt'), 'partial');
    throw new Error('model failed');
  };
  await expect(
    askSession(chat.sessionId!, { text: '尝试', attachments: [], context: [], comments: [] }),
  ).rejects.toThrow('model failed');
  expect(await listSessionTurnChanges(chat.sessionId!)).toMatchObject([
    {
      runStatus: 'failed',
      files: [{ path: join(shareOf(chat.cwd!), 'partial.txt'), status: 'added' }],
    },
  ]);
});

it('投递指定的权限只在本次运行生效，结束后还原会话权限', async () => {
  state.configured = true;
  const chat = await newSession(null);
  writePermissionMode(chat.sessionId!, 'approval');
  let during: string | undefined;
  state.onPrompt = () => {
    during = readPermissionMode(chat.sessionId!);
  };
  await askSession(
    chat.sessionId!,
    { text: '任务', attachments: [], context: [], comments: [] },
    undefined,
    { signal: new AbortController().signal, onDelivered: () => {}, mode: 'plan' },
  );
  expect(during).toBe('plan');
  expect(readPermissionMode(chat.sessionId!)).toBe('approval');
});

it('有用量记录的 Responses 空回复结束后，下一次提问新开一轮', async () => {
  state.configured = true;
  const id = (await newSession(null)).sessionId!;
  state.onPrompt = () => {
    state.messages.push(
      assistant([], {
        api: 'openai-responses',
        stopReason: 'stop',
        usage: { input: 12, output: 0, cacheRead: 0, cacheWrite: 0 },
      }),
    );
  };
  const input = { text: '提问', attachments: [], context: [], comments: [] };
  await askSession(id, input);
  invalidateSessions();
  const response = await askSession(id, input);
  const turns = response.messages.filter((message) => message.role === 'user');
  expect(new Set(turns.map((message) => message.turnId)).size).toBe(2);
});

it.each(['toolUse', 'aborted', 'error'] as const)(
  '%s 中断后到最终回答沿用同一轮，重新打开后仍累计改动',
  async (stopReason) => {
    state.configured = true;
    const chat = await newSession(null);
    const id = chat.sessionId!;
    const path = join(shareOf(chat.cwd!), 'output.txt');
    writeFileSync(path, 'original');
    state.onPrompt = async () => {
      await state.beforeTool?.(bashCall);
      const step = state.prompts.length;
      writeFileSync(path, step < 3 ? `intermediate-${step}` : 'final');
      state.messages.push(
        step < 3
          ? assistant(
              stopReason === 'toolUse'
                ? [{ type: 'toolCall', id: `ask-${step}`, name: 'ask_user', arguments: {} }]
                : [{ type: 'thinking', thinking: '尚未完成' }],
              { stopReason },
            )
          : assistant([{ type: 'text', text: '完成' }], { stopReason: 'stop' }),
      );
    };
    const input = { text: '继续', attachments: [], context: [], comments: [] };
    await askSession(id, input);
    const [first] = await listSessionTurnChanges(id);
    invalidateSessions();
    await askSession(id, input);
    const response = await askSession(id, input);
    expect(new Set(response.messages.map((message) => message.turnId))).toEqual(
      new Set([first!.turnId]),
    );
    expect(await listSessionTurnChanges(id)).toMatchObject([
      { turnId: first!.turnId, startedAt: first!.startedAt },
    ]);
    expect(
      await readSessionTurnFileChange(id, first!.turnId, join(shareOf(chat.cwd!), 'output.txt')),
    ).toMatchObject({
      before: 'original',
      after: 'final',
    });
    await askSession(id, input);
    expect(await listSessionTurnChanges(id)).toHaveLength(2);
    await chatFiles.revertChatTurns(id, [first!.turnId]);
    expect(readFileSync(path, 'utf8')).toBe('original');
  },
);

it('重开会话时把上次没跑完的轮次记为中断，新轮次单独记录', async () => {
  state.configured = true;
  const chat = await newSession(null);
  const id = chat.sessionId!;
  state
    .db!.prepare(
      `INSERT INTO agent_turns (session_id, turn_id, state, updated_at)
       VALUES (?, 'crashed-turn', 'running', ?)`,
    )
    .run(id, new Date().toISOString());
  state.onPrompt = async () => {};
  const response = await askSession(id, {
    text: '继续',
    attachments: [],
    context: [],
    comments: [],
  });
  const turnState = (turnId: string) =>
    state
      .db!.prepare('SELECT state FROM agent_turns WHERE session_id=? AND turn_id=?')
      .get(id, turnId);
  expect(turnState('crashed-turn')).toEqual({ state: 'interrupted' });
  expect(turnState(response.messages[0]!.turnId!)).toEqual({ state: 'completed' });
});

it('用户停止仍冻结已产生的文件，并在删除会话时清理快照', async () => {
  state.configured = true;
  const chat = await newSession(null);
  state.onPrompt = async () => {
    await state.beforeTool?.(bashCall);
    writeFileSync(join(shareOf(chat.cwd!), 'stopped.txt'), 'partial');
    cancelRun(chat.sessionId!);
  };
  await askSession(chat.sessionId!, { text: '停止', attachments: [], context: [], comments: [] });
  const [turn] = await listSessionTurnChanges(chat.sessionId!);
  expect(turn).toMatchObject({
    runStatus: 'stopped',
    files: [{ path: join(shareOf(chat.cwd!), 'stopped.txt'), status: 'added' }],
  });
  await deleteSession(chat.sessionId!);
  expect(existsSync(join(state.root, 'chat-changes', chat.sessionId!))).toBe(false);
  expect(existsSync(join(state.root, 'chat-local-history', chat.sessionId!))).toBe(false);
});

it('远程会话的轮次改动快照标记为不可用', async () => {
  state.configured = true;
  state
    .db!.prepare(
      "INSERT INTO remotes VALUES ('remote-id', 'gpu', 'root@10.0.0.5', NULL, NULL, 'x')",
    )
    .run();
  state
    .db!.prepare(
      "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('remote-project', NULL, '远程', 'project', '/remote/project', 'remote-id', 'x')",
    )
    .run();
  const chat = await newSession('remote-project');
  await askSession(chat.sessionId!, {
    text: '读取远程',
    attachments: [],
    context: [],
    comments: [],
  });
  expect(await listSessionTurnChanges(chat.sessionId!)).toMatchObject([
    { state: 'unavailable', files: [] },
  ]);
});

it('快照失败不阻止模型运行，结果明确标记 unavailable', async () => {
  state.configured = true;
  const chat = await newSession(null);
  vi.spyOn(chatFiles, 'startChatTurn').mockRejectedValueOnce(new Error('scan failed'));
  await askSession(chat.sessionId!, {
    text: '继续回答',
    attachments: [],
    context: [],
    comments: [],
  });
  expect(state.prompts).toHaveLength(1);
  expect(await listSessionTurnChanges(chat.sessionId!)).toMatchObject([
    { state: 'unavailable', warnings: ['scan failed'] },
  ]);
});

it('模型请求不等目录快照，工具执行前才等它拍完', async () => {
  state.configured = true;
  const chat = await newSession(null);
  let finishCapture!: () => void;
  vi.spyOn(chatFiles, 'startChatTurn').mockReturnValueOnce(
    new Promise((resolve) => {
      finishCapture = () => resolve();
    }),
  );
  let toolReleased = false;
  state.onPrompt = async () => {
    const tool = state.beforeTool?.(bashCall)?.then(() => {
      toolReleased = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(toolReleased).toBe(false);
    finishCapture();
    await tool;
  };
  await askSession(chat.sessionId!, { text: '改文件', attachments: [], context: [], comments: [] });
  expect(toolReleased).toBe(true);
  expect(await listSessionTurnChanges(chat.sessionId!)).toMatchObject([{ state: 'complete' }]);
});

it('普通聊天的附件存入 会话工作目录的 uploads，以引用发给模型而不内联内容', async () => {
  state.configured = true;
  const bytes = Buffer.from([80, 75, 3, 4, 255, 0]);
  const document = stageChatMedia('汇报.pptx', bytes);
  const note = stageChatMedia('notes.txt', Buffer.from('附件正文'));
  const chat = await newSession(null);
  const response = await askSession(chat.sessionId!, {
    text: '',
    attachments: [document.id, note.id],
    context: [],
    comments: [],
  });
  expect(state.prompts[0]).toContain(
    `- ${join(chat.cwd!, 'uploads', '汇报.pptx')}\n- ${join(chat.cwd!, 'uploads', 'notes.txt')}`,
  );
  expect(state.prompts[0]).toContain('document-reading skill');
  expect(state.prompts[0]).not.toContain('附件正文');
  expect(state.prompts[0]).not.toContain(bytes.toString('utf8'));
  expect(response.messages[0]).toMatchObject({
    role: 'user',
    attachments: [{ name: document.name }, { name: note.name }],
  });
  const uploads = join(chat.cwd!, 'uploads');
  expect(readFileSync(join(uploads, '汇报.pptx')).equals(bytes)).toBe(true);
  expect(readFileSync(join(uploads, 'notes.txt'), 'utf8')).toBe('附件正文');
  expect(() => readChatAttachment(document.id)).toThrow('不存在');
});

it('再次发送同名同内容的附件时复用已有副本，内容不同才另存', async () => {
  state.configured = true;
  const chat = await newSession(null);
  const send = (text: string) =>
    askSession(chat.sessionId!, {
      text: '',
      attachments: [stageChatMedia('notes.txt', Buffer.from(text)).id],
      context: [],
      comments: [],
    });
  await send('v1');
  await send('v1');
  await send('v2');
  expect(readdirSync(join(chat.cwd!, 'uploads')).sort()).toEqual(['notes (2).txt', 'notes.txt']);
  expect(state.prompts[1]).toContain(`- ${join(chat.cwd!, 'uploads', 'notes.txt')}\n`);
  expect(state.prompts[2]).toContain(`- ${join(chat.cwd!, 'uploads', 'notes (2).txt')}\n`);
});

it('项目会话的文档附件仍以原文件引用发送', async () => {
  state.configured = true;
  const projectId = crypto.randomUUID();
  const directory = join(state.root, 'project');
  mkdirSync(directory);
  state
    .db!.prepare(
      "INSERT INTO workspace_entries (id, name, kind, local_path, updated_at) VALUES (?, 'project', 'project', ?, 'now')",
    )
    .run(projectId, directory);
  const document = stageChatMedia('汇报.pptx', Buffer.from([80, 75, 3, 4, 255, 0]));
  const attachment = readChatAttachment(document.id);
  if (!('path' in attachment)) throw new Error('expected document file');
  const chat = await newSession(projectId);
  await askSession(chat.sessionId!, {
    text: '',
    attachments: [document.id],
    context: [],
    comments: [],
  });
  expect(state.prompts[0]).toContain(JSON.stringify(attachment.path));
  expect(existsSync(join(directory, 'uploads'))).toBe(false);
});

it('文档附件按会话归属判断远程：本地路径落在远程项目根下也照常发送', async () => {
  state.configured = true;
  state
    .db!.prepare(
      "INSERT INTO remotes VALUES ('remote-id', 'gpu', 'root@10.0.0.5', NULL, NULL, 'x')",
    )
    .run();
  state
    .db!.prepare(
      "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('remote-project', NULL, '远程', 'project', ?, 'remote-id', 'x')",
    )
    .run(state.root.replace(/\\/g, '/'));
  const ask = (sessionId: string) => {
    writePermissionMode(sessionId, 'full');
    return askSession(sessionId, {
      text: '',
      attachments: [stageChatMedia('汇报.pptx', Buffer.from([80, 75, 3, 4])).id],
      context: [],
      comments: [],
    });
  };
  await ask((await newSession(null)).sessionId!);
  expect(state.prompts[0]).toContain('document-reading skill');
  await expect(ask((await newSession('remote-project')).sessionId!)).rejects.toThrow(
    '文档附件目前只支持本机会话',
  );
});

it('只带回复评论也能发送：评论进 prompt，历史消息还原为结构化评论', async () => {
  state.configured = true;
  const chat = await newSession(null);
  const comments = [
    { quote: '复杂度是 O(n²)', comment: '为什么不是 O(n log n)？' },
    { quote: '用哈希表', comment: '' },
  ];
  const response = await askSession(chat.sessionId!, {
    text: '',
    attachments: [],
    context: [],
    comments,
  });
  expect(state.prompts[0]).toContain(
    '<comment>\n<quote>\n复杂度是 O(n²)\n</quote>\n为什么不是 O(n log n)？\n</comment>',
  );
  expect(state.prompts[0]).toContain('<comment>\n<quote>\n用哈希表\n</quote>\n\n</comment>');
  expect(response.messages[0]).toMatchObject({ role: 'user', content: '', comments });
});

it('文件修改请求：带文件与行号进 prompt，并把文件作为引用', async () => {
  state.configured = true;
  const chat = await newSession(null);
  writePermissionMode(chat.sessionId!, 'full');
  const path = join(chat.cwd!, '笔记.md');
  const referencePath = path;
  const comments = [{ quote: '第二段', comment: '', file: { path, startLine: 3, endLine: 4 } }];
  const response = await askSession(chat.sessionId!, {
    text: '改得更简洁',
    attachments: [],
    context: [],
    comments,
  });
  expect(state.prompts[0]).toContain(
    `<change_request file="${referencePath}" lines="3-4">\n<quote>\n第二段\n</quote>\n\n</change_request>`,
  );
  expect(state.prompts[0]).toContain(`- ${referencePath}\n`);
  expect(response.messages[0]).toMatchObject({
    role: 'user',
    comments,
    sources: [{ key: referencePath }],
  });
});

it('文件夹引用把目录路径交给 Agent 按需列出', async () => {
  state.configured = true;
  const external = mkdtempSync(join(process.cwd(), 'nisyro-reference-folder-'));
  try {
    const folder = `${external.replaceAll('\\', '/')}/整理 资料/`;
    mkdirSync(folder);
    const chat = await newSession(null);
    const response = await askSession(chat.sessionId!, {
      text: `整理 @${folder}`,
      attachments: [],
      context: [folder],
      comments: [],
    });
    expect(state.prompts[0]).toContain('use ls for directories');
    expect(state.prompts[0]).toContain(`- ${folder}\n`);
    expect(response.messages[0]?.sources).toEqual([{ key: folder, title: folder }]);
  } finally {
    rmSync(external, { recursive: true, force: true });
  }
});

it('引用的会话由 Agent 按需 session_read，历史消息带回引用', async () => {
  state.configured = true;
  const chat = await newSession(null);
  writePermissionMode(chat.sessionId!, 'full');
  state
    .db!.prepare(
      'INSERT INTO sessions (id, project_id, file, title, archived, created_at, updated_at) VALUES (?, NULL, ?, ?, 0, ?, ?)',
    )
    .run('s-1', 'ref.jsonl', '复习计划', 'now', 'now');
  const sessions = [{ id: 's-1', title: '复习计划' }];
  const response = await askSession(chat.sessionId!, {
    text: '接着 @复习计划 做',
    attachments: [],
    context: [],
    sessions: [
      { id: 's-1', title: 'obsolete' },
      { id: 'missing', title: 'gone' },
    ],
    comments: [],
  });
  expect(state.prompts[0]).toContain(
    'User-referenced sessions in this project (use session_read as needed):\n- 复习计划 (sessionId: s-1)\n',
  );
  expect(response.messages[0]).toMatchObject({
    role: 'user',
    content: '接着 @复习计划 做',
    sessions,
  });
});

const assistant = (
  content: Extract<AgentMessage, { role: 'assistant' }>['content'],
  extra: object = {},
): AgentMessage => ({
  role: 'assistant',
  content,
  api: 'openai-completions',
  provider: 'nisyro',
  model: 'm',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'toolUse',
  timestamp: 20,
  ...extra,
});

describe('projectMessages', () => {
  it('一轮内的思考、工具与正文合成一条回复，工具结果按 id 回填', () => {
    const messages = [
      { role: 'user', content: '改一下 a.txt', timestamp: 10 },
      assistant([
        { type: 'thinking', thinking: '先读文件' },
        { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a.txt' } },
      ]),
      {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: 'read',
        content: [{ type: 'text', text: 'alpha' }],
        isError: false,
        timestamp: 30,
      },
      assistant([{ type: 'text', text: '改好了' }], { stopReason: 'stop', timestamp: 40 }),
    ] as AgentMessage[];
    const [user, reply] = projectMessages(messages);
    expect(user).toMatchObject({ role: 'user', content: '改一下 a.txt' });
    expect(reply).toMatchObject({ role: 'assistant', content: '改好了', startedAt: 10 });
    expect(reply!.parts!.map((part) => part.type)).toEqual(['reasoning', 'tools', 'text']);
    expect(reply!.toolResults![0]).toMatchObject({
      name: 'read',
      input: { path: 'a.txt' },
      output: { text: 'alpha' },
      finishedAt: 30,
    });
  });

  it('工具结果里的图片本体透传到 output.image，供轨迹预览', () => {
    const messages = [
      { role: 'user', content: '读一下 05.jpg', timestamp: 10 },
      assistant([{ type: 'toolCall', id: 't1', name: 'read', arguments: { path: '05.jpg' } }]),
      {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: 'read',
        content: [
          { type: 'text', text: 'Read image file [image/jpeg]' },
          { type: 'image', mimeType: 'image/jpeg', data: 'aGVsbG8=' },
        ],
        isError: false,
        timestamp: 30,
      },
    ] as AgentMessage[];
    const [, reply] = projectMessages(messages);
    expect(reply!.toolResults![0]!.output).toEqual({
      text: 'Read image file [image/jpeg]',
      image: { mimeType: 'image/jpeg', data: 'aGVsbG8=' },
    });
  });

  it('模型报错的回复标记中断并给出原因', () => {
    const [, reply] = projectMessages([
      { role: 'user', content: 'hi', timestamp: 1 },
      assistant([], { stopReason: 'error', errorMessage: '401: unauthorized' }),
    ] as AgentMessage[]);
    expect(reply).toMatchObject({ interrupted: true });
    expect(reply!.content).toContain('401');
  });
});

describe('会话归属与 cwd', () => {
  it('项目会话的 cwd 是项目目录；空会话入口每个项目只有一个', async () => {
    state
      .db!.prepare(
        "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('p1', NULL, '课题', 'project', ?, NULL, 'x')",
      )
      .run(state.root);
    const first = await newSession('p1');
    expect(first).toMatchObject({ projectId: 'p1', cwd: state.root });
    expect((await newSession('p1')).sessionId).toBe(first.sessionId);
    expect(openSession(first.sessionId!).projectId).toBe('p1');
  });

  it('随聊会话的 cwd 是存储目录下 chat-sessions/<id> 的私有目录，目录随即建好', async () => {
    const chat = await newSession(null);
    const dir = join(state.root, 'Nisyro', 'chat-sessions', chat.sessionId!);
    expect(chat.cwd).toBe(dir);
    expect(statSync(dir).isDirectory()).toBe(true);
    expect((await newSession(null)).sessionId).toBe(chat.sessionId);
    expect(openSession(chat.sessionId!).cwd).toBe(dir);
  });

  it('工作目录不同或未设置的空会话都不复用', async () => {
    const otherDir = join(state.root, 'other-session-workdir');
    state
      .db!.prepare(
        `INSERT INTO sessions (id, project_id, file, cwd, created_at, updated_at)
         VALUES ('old-null', NULL, '', NULL, 'x', 'x'), ('other-cwd', NULL, '', ?, 'x', 'x')`,
      )
      .run(otherDir);
    const chat = await newSession(null);
    expect(['old-null', 'other-cwd']).not.toContain(chat.sessionId);
    expect(chat.cwd).toBe(join(state.root, 'Nisyro', 'chat-sessions', chat.sessionId!));
    expect((await newSession(null)).sessionId).toBe(chat.sessionId);
  });

  it('新项目会话的 cwd 仍解析到项目目录，库里的 cwd 保持 NULL', async () => {
    state
      .db!.prepare(
        "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('p1', NULL, '课题', 'project', ?, NULL, 'x')",
      )
      .run(state.root);
    const session = await newSession('p1');
    expect(session.cwd).toBe(state.root);
    expect(state.db!.prepare('SELECT cwd FROM sessions WHERE id=?').get(session.sessionId)).toEqual(
      { cwd: null },
    );
  });

  it('cwd 为 NULL 时项目会话取项目目录，通用会话（如项目降格后）取工作区根', () => {
    state
      .db!.prepare(
        "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('p1', NULL, '课题', 'project', ?, NULL, 'x')",
      )
      .run(state.root);
    state
      .db!.prepare(
        `INSERT INTO sessions (id, project_id, file, cwd, created_at, updated_at)
         VALUES ('old-project', 'p1', '', NULL, 'x', 'x'), ('old-chat', NULL, '', NULL, 'x', 'x')`,
      )
      .run();
    expect(openSession('old-project').cwd).toBe(state.root);
    expect(openSession('old-chat').cwd).toBe(join(state.root, 'Nisyro', 'workspace'));
  });

  it('移动会话改写归属与 cwd，重建空闲实例；回答进行中拒绝移动', async () => {
    state.configured = true;
    state
      .db!.prepare(
        "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('p1', NULL, '课题', 'project', ?, NULL, 'x')",
      )
      .run(state.root);
    const id = (await newSession(null)).sessionId!;
    const privateDir = join(state.root, 'Nisyro', 'chat-sessions', id);
    await askSession(id, { text: '你好', attachments: [], context: [], comments: [] });

    moveSession(id, 'p1');
    expect(openSession(id)).toMatchObject({ projectId: 'p1', cwd: state.root });
    expect(state.disposed).toBe(1);
    moveSession(id, null);
    expect(openSession(id)).toMatchObject({ projectId: null, cwd: privateDir });

    let finish!: () => void;
    state.onPrompt = () => new Promise<void>((resolve) => (finish = resolve));
    const ask = askSession(id, { text: '慢慢想', attachments: [], context: [], comments: [] });
    await vi.waitFor(() => expect(state.prompts).toHaveLength(2));
    expect(() => moveSession(id, 'p1')).toThrow('请等待当前回答完成');
    finish();
    await ask;
  });

  it('项目目录不存在时拒绝新建会话，不回退到其他目录', async () => {
    state
      .db!.prepare(
        "INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at) VALUES ('p2', NULL, '丢失', 'project', ?, NULL, 'x')",
      )
      .run(join(state.root, 'missing'));
    await expect(newSession('p2')).rejects.toThrow('项目目录不存在');
  });
});

describe('会话命令', () => {
  const titleOf = (id: string) =>
    (state.db!.prepare('SELECT title FROM sessions WHERE id=?').get(id) as { title: string }).title;

  it('首条消息写入后，模型回复和标题生成前就能列出新会话', async () => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    let listed: string[] = [];
    state.onPrompt = async () => {
      await Promise.resolve();
      listed = listSessions(null, '').map((session) => session.id);
    };
    await askSession(id, { text: 'hello', attachments: [], context: [], comments: [] });
    expect(listed).toContain(id);
  });

  it('仅用首条正文和当前会话模型的最低思考档位生成标题', async () => {
    state.configured = true;
    const provider = state.providers[0]!;
    provider.modelConfigs = { m2: { effort: 'high', effortLevels: ['low', 'high'] } };
    const id = (await newSession(null)).sessionId!;
    await setSessionModel(id, provider.id, 'm2');
    vi.mocked(summarizeSessionTitle).mockResolvedValueOnce('咖啡冲煮');
    const input = { text: '怎么用手冲壶冲咖啡？', attachments: [], context: [], comments: [] };
    await askSession(id, input);
    await askSession(id, { ...input, text: '水温要多少？' });

    expect(summarizeSessionTitle).toHaveBeenCalledExactlyOnceWith(
      { provider, model: 'm2', effort: 'low' },
      input.text,
    );
    expect(titleOf(id)).toBe('咖啡冲煮');
  });

  it('每次最多补生成三个最近 24 小时内未归档的临时标题', async () => {
    state.configured = true;
    const { SessionManager } = await loadPi();
    const directory = join(state.root, 'sessions');
    mkdirSync(directory);
    const now = Date.now();
    const insert = state.db!.prepare(
      `INSERT INTO sessions (id, file, title, title_temporary, message_count, archived,
        provider_id, model, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, 'p1', 'm2', ?, ?)`,
    );
    const sessions = [
      { id: 'archived', hoursAgo: 0, temporary: 1, archived: 1 },
      { id: 'manual', hoursAgo: 0, temporary: 0, archived: 0 },
      { id: 'recent-1', hoursAgo: 1, temporary: 1, archived: 0 },
      { id: 'recent-2', hoursAgo: 2, temporary: 1, archived: 0 },
      { id: 'recent-3', hoursAgo: 3, temporary: 1, archived: 0 },
      { id: 'recent-4', hoursAgo: 4, temporary: 1, archived: 0 },
      { id: 'old', hoursAgo: 25, temporary: 1, archived: 0 },
    ];
    for (const { id, hoursAgo, temporary, archived } of sessions) {
      const manager = SessionManager.create(state.root, directory);
      const file = manager.getSessionFile()!;
      const timestamp = now - hoursAgo * 60 * 60 * 1000;
      const at = new Date(timestamp).toISOString();
      const message = {
        role: 'user',
        content: `${encodeMeta({ turnId: id, body: id })}附件正文`,
        timestamp,
      };
      writeFileSync(
        file,
        [manager.getHeader(), { type: 'message', id, parentId: null, timestamp: at, message }]
          .map((entry) => JSON.stringify(entry))
          .join('\n'),
      );
      insert.run(id, file, `临时 ${id}`, temporary, archived, at, at);
    }
    const titles = vi.mocked(summarizeSessionTitle);
    titles
      .mockResolvedValueOnce('当前标题')
      .mockRejectedValueOnce(new Error('request failed'))
      .mockResolvedValueOnce('第二个标题')
      .mockResolvedValueOnce('第三个标题');
    const chat = await newSession(null);
    await askSession(chat.sessionId!, {
      text: '当前问题',
      attachments: [],
      context: [],
      comments: [],
    });

    await vi.waitFor(() => expect(titleOf('recent-3')).toBe('第三个标题'));
    expect(titles.mock.calls.map(([, question]) => question)).toEqual([
      '当前问题',
      'recent-1',
      'recent-2',
      'recent-3',
    ]);
    expect(titles.mock.calls.slice(1).map(([selection]) => selection.model)).toEqual([
      'm2',
      'm2',
      'm2',
    ]);
    expect(sessions.map(({ id }) => titleOf(id))).toEqual([
      '临时 archived',
      '临时 manual',
      '临时 recent-1',
      '第二个标题',
      '第三个标题',
      '临时 recent-4',
      '临时 old',
    ]);
  });

  it('/name 改过的标题，首条消息不再覆盖', async () => {
    state.configured = true;
    const chat = await newSession(null);
    await runSessionCommand(chat.sessionId!, 'name', '新对话');
    await askSession(chat.sessionId!, {
      text: '第一句话',
      attachments: [],
      context: [],
      comments: [],
    });
    expect(titleOf(chat.sessionId!)).toBe('新对话');
    expect(summarizeSessionTitle).not.toHaveBeenCalled();
  });

  it('/reload 结束当前实例并立刻按新配置重建；没配模型时只结束', async () => {
    state.configured = true;
    const chat = await newSession(null);
    await askSession(chat.sessionId!, { text: '你好', attachments: [], context: [], comments: [] });
    expect(state.opened).toBe(1);
    await runSessionCommand(chat.sessionId!, 'reload', '');
    expect(state.disposed).toBe(1);
    expect(state.opened).toBe(2);

    state.configured = false;
    await runSessionCommand(chat.sessionId!, 'reload', '');
    expect(state.disposed).toBe(2);
    expect(state.opened).toBe(2);
  });

  it('/compact 带上说明交给 Pi；常见失败换成能看懂的说明；用户取消不算失败', async () => {
    state.configured = true;
    const chat = await newSession(null);
    await runSessionCommand(chat.sessionId!, 'compact', '保留接口设计的结论');
    await runSessionCommand(chat.sessionId!, 'compact', '');
    expect(state.compactCalls).toEqual(['保留接口设计的结论', undefined]);

    state.compact = async () => {
      throw new Error('Nothing to compact (session too small)');
    };
    await expect(runSessionCommand(chat.sessionId!, 'compact', '')).rejects.toThrow(
      '对话还太短，没有可压缩的内容',
    );
    state.compact = async () => {
      throw new Error('provider exploded');
    };
    await expect(runSessionCommand(chat.sessionId!, 'compact', '')).rejects.toThrow(
      '压缩失败：provider exploded',
    );
    state.compact = async () => {
      throw new Error('Compaction cancelled');
    };
    await expect(runSessionCommand(chat.sessionId!, 'compact', '')).resolves.toMatchObject({
      sessionId: chat.sessionId,
    });
  });

  it('/autocompact 按模型共享阈值，设置和回执留在本地', async () => {
    state.configured = true;
    const first = (await newSession(null)).sessionId!;
    const reply = async (id: string, args: string) =>
      (await runLocalSessionCommand(id, 'autocompact', args)).at(-1)!;
    expect((await reply(first, '300000')).reply).toContain('300k tokens');
    expect((await reply(first, '300k')).reply).toContain('300k tokens');
    expect((await reply(first, '1m')).reply).toContain('1m tokens');
    expect((await reply(first, '500m')).reply).toContain(
      '500m tokens（预留输出后上限为 983.616k）',
    );
    expect((await reply(first, '200')).reply).toContain('200k tokens');
    await reply(first, '5');
    expect((await reply(first, '')).reply).toContain('5k tokens');
    await reply(first, 'bad');
    expect((await reply(first, '')).reply).toContain('5k tokens');
    await reply(first, '200');
    expect(state.messages).toEqual([]);
    expect(listSessions(null, '')).toEqual([]);
    expect(listSessions(null, '', true)).toMatchObject([{ id: first }]);
    const second = (await newSession(null)).sessionId!;
    expect(second).not.toBe(first);
    expect((await reply(second, '')).reply).toContain('200k tokens（来自设置）');
    await setSessionModel(second, 'p1', 'm2');
    expect((await reply(second, '')).reply).toContain('983.616k tokens（默认）');
    const input = { text: '继续', attachments: [], context: [], comments: [] };
    state.contextTokens = 200_000;
    state.onPrompt = () => {
      state.messages.push({
        role: 'assistant',
        model: state.modelSwitches.at(-1)!,
        provider: 'openai',
        api: 'openai-completions',
        timestamp: Date.now(),
        content: [{ type: 'text', text: 'ok' }],
        stopReason: 'stop',
        usage: {
          input: 199_999,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 200_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      });
    };
    await askSession(second, input);
    expect(state.compactCalls).toEqual([]);

    await setSessionModel(second, 'p1', 'm');
    const compact = vi.fn(async () => {
      state.contextTokens = null;
    });
    state.compact = compact;
    await askSession(second, input);
    expect(compact).toHaveBeenCalledTimes(1);
    expect(state.prompts.every((prompt) => !prompt.includes('/autocompact'))).toBe(true);
    expect(await reply(second, 'auto')).toMatchObject({
      input: '/自动压缩 默认',
      reply: expect.stringContaining('已恢复默认'),
    });
    expect((await reply(first, '')).reply).toContain('（默认）');
  });

  it('/review 把审查范围附在提示词里，界面只显示命令，出错时留在本地回执', async () => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    expect((await runLocalSessionCommand(id, 'review', 'nope')).at(-1)).toMatchObject({
      input: '/代码审查 nope',
      reply: '找不到分支「nope」',
    });
    expect(state.prompts).toEqual([]);
    expect(await runLocalSessionCommand(id, 'review', '')).toHaveLength(1);
    expect(state.prompts[0]).toMatch(/Review the current code changes\.\n\n\/代码审查$/);
    expect(openSession(id).messages[0]).toMatchObject({ role: 'user', content: '/代码审查' });
  });

  it('/review 的只读约束拦截写工具，审查结束后恢复原有工具', async () => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    let blocked: string | undefined;
    let allowed: string | undefined;
    state.onPrompt = async () => {
      blocked = await state.beforeTool!({
        toolName: 'write',
        toolCallId: 'write-call',
        input: { path: 'a.txt' },
      });
      allowed = await state.beforeTool!({
        toolName: 'read',
        toolCallId: 'read-call',
        input: { path: 'a.txt' },
      });
    };
    await runLocalSessionCommand(id, 'review', '');
    state.onPrompt = null;
    expect(blocked).toContain('read-only');
    expect(blocked).toContain('"write"');
    expect(allowed).toBeUndefined();
    expect(
      await state.beforeTool!({
        toolName: 'write',
        toolCallId: 'after-review',
        input: { path: 'a.txt' },
      }),
    ).toBeUndefined();
  });

  it('回答进行中不执行命令，也不打断它', async () => {
    state.configured = true;
    const chat = await newSession(null);
    let finish!: () => void;
    state.onPrompt = () => new Promise<void>((resolve) => (finish = resolve));
    const ask = askSession(chat.sessionId!, {
      text: '慢慢想',
      attachments: [],
      context: [],
      comments: [],
    });
    await vi.waitFor(() => expect(state.prompts).toHaveLength(1));
    await expect(runSessionCommand(chat.sessionId!, 'compact', '')).rejects.toThrow(
      '请等待当前回答完成',
    );
    await expect(runSessionCommand(chat.sessionId!, 'reload', '')).rejects.toThrow(
      '请等待当前回答完成',
    );
    expect(state.compactCalls).toEqual([]);
    expect(state.disposed).toBe(0);
    finish();
    await ask;
  });

  it('压缩期间配置变了：不中止压缩，压缩完再丢弃实例；期间发消息给出说明', async () => {
    state.configured = true;
    const chat = await newSession(null);
    let finish!: () => void;
    state.compact = () => {
      state.compacting = true;
      return new Promise<void>((resolve) => (finish = resolve)).finally(() => {
        state.compacting = false;
      });
    };
    const compact = runSessionCommand(chat.sessionId!, 'compact', '');
    await vi.waitFor(() => expect(state.compacting).toBe(true));
    invalidateSessions();
    expect(state.disposed).toBe(0);
    await expect(
      askSession(chat.sessionId!, { text: '插一句', attachments: [], context: [], comments: [] }),
    ).rejects.toThrow('正在压缩上下文');
    finish();
    await compact;
    await vi.waitFor(() => expect(state.disposed).toBe(1));
  });
});

describe('上下文用量', () => {
  const stats = (tokens: number | null) => ({
    contextUsage: {
      tokens,
      contextWindow: 200_000,
      percent: tokens === null ? null : (tokens / 200_000) * 100,
    },
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });

  it('压缩后实际用量未知时显示估计值，有了实际用量就不再用它', () => {
    expect(contextUsageView(stats(null) as never, 30_000)).toMatchObject({
      tokens: 30_000,
      percent: 15,
      estimated: true,
    });
    expect(contextUsageView(stats(null) as never)).toMatchObject({ tokens: null, percent: null });
    const actual = contextUsageView(stats(50_000) as never, 30_000);
    expect(actual).toMatchObject({ tokens: 50_000, percent: 25 });
    expect(actual?.estimated).toBeUndefined();
  });

  it('生成速度只用首末输出之间的时间，未测量的响应省略指标', async () => {
    state.configured = true;
    state.sessionStats = stats(10_000);
    const { sessionId } = await newSession(null);
    const send = () =>
      askSession(sessionId!, { text: '你好', attachments: [], context: [], comments: [] });
    const emit = (event: AgentSessionEvent) => {
      for (const listener of state.listeners) listener(event);
    };
    const message = {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'openai',
      model: 'm',
      content: [{ type: 'text', text: '你好' }],
      stopReason: 'stop',
      timestamp: 1000,
      durationMs: 15_000,
      usage: {
        input: 9968,
        output: 32,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    } satisfies Extract<AgentMessage, { role: 'assistant' }>;
    const finish = () => {
      state.messages.push(message);
      emit({ type: 'message_end', message });
    };
    state.onPrompt = () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1500);
      const monotonicNow = vi.spyOn(performance, 'now');
      for (const [time, delta] of [
        [1500, ''],
        [1750, '思考'],
        [2000, '更多'],
      ] as const) {
        now.mockReturnValue(time);
        monotonicNow.mockReturnValue(time);
        emit({
          type: 'message_update',
          message,
          assistantMessageEvent: {
            type: 'thinking_delta',
            contentIndex: 0,
            delta,
            partial: message,
          },
        });
      }
      now.mockRestore();
      monotonicNow.mockRestore();
      finish();
    };
    expect((await send()).contextUsage).toMatchObject({ ttftMs: 750, tokensPerSecond: 124 });

    state.onPrompt = finish;
    expect((await send()).contextUsage).toEqual(stats(10_000).contextUsage);
  });
});

describe('会话级模型', () => {
  const ask = (id: string, text = '你好') =>
    askSession(id, { text, attachments: [], context: [], comments: [] });

  it('切换只影响本会话；新会话沿用最近发过消息的会话', async () => {
    state.configured = true;
    const a = (await newSession(null)).sessionId!;
    await ask(a);
    const b = (await newSession(null)).sessionId!;
    await ask(b);
    expect((await setSessionModel(a, 'p1', 'm2')).model).toBe('m2');
    expect(openSession(b).model).toBe('m');
    await ask(a);
    expect((await newSession(null)).model).toBe('m2');
  });

  it('空闲实例就地切换，运行中的一轮用原模型、结束后才按新选择重建', async () => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    await ask(id);
    await setSessionModel(id, 'p1', 'm2');
    expect(state.modelSwitches).toEqual(['m2']);

    let finish!: () => void;
    state.onPrompt = () => new Promise<void>((resolve) => (finish = resolve));
    const running = ask(id, '慢慢想');
    await vi.waitFor(() => expect(state.prompts).toHaveLength(2));
    await setSessionModel(id, 'p1', 'm');
    expect(state.modelSwitches).toEqual(['m2']);
    finish();
    await running;
    expect(state.disposed).toBe(1);
    expect(openSession(id).model).toBe('m');
  });

  it('提供商停用后会话保留原选择但不能发送，另选模型后恢复', async () => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    await ask(id);
    invalidateSessions();
    state.providers.push({ ...state.providers[0]!, id: 'p2', name: 'other' });
    state.providers[0]!.enabled = false;
    expect(openSession(id)).toMatchObject({ providerId: 'p1', model: 'm', modelUnavailable: true });
    await expect(ask(id)).rejects.toThrow('另选模型');
    await expect(setSessionModel(id, 'p1', 'm')).rejects.toThrow('已停用');
    await setSessionModel(id, 'p2', 'm');
    await ask(id);
    expect(openSession(id)).toMatchObject({ providerId: 'p2', modelUnavailable: false });
  });
});

it.each(['approval', 'auto-approval', 'full'] as const)(
  '%s 模式停止任务直接校验会话归属，不请求用户审批',
  async (mode) => {
    state.configured = true;
    const id = (await newSession(null)).sessionId!;
    writePermissionMode(id, mode);
    await askSession(id, { text: '开始', attachments: [], context: [], comments: [] });
    const stop = state.tools.find((tool) => tool.name === 'task_stop')!;
    await expect(
      stop.execute(
        'stop-call',
        { taskId: 'another-session-task' },
        undefined,
        undefined,
        undefined as never,
      ),
    ).rejects.toThrow('No such background task');
  },
);
it('rejects a blocked user submission before dispatching the prompt or generating a title', async () => {
  state.configured = true;
  const id = (await newSession(null)).sessionId!;
  state.db!.prepare("INSERT INTO workspace_settings VALUES ('agent-hooks',?)").run(
    JSON.stringify({
      enabled: true,
      rules: [
        {
          id: crypto.randomUUID(),
          name: 'check',
          enabled: true,
          event: 'UserPromptSubmit',
          matcher: '',
          condition: 'private*',
          directory: '',
          action: 'block',
          value: 'blocked',
          shell: 'native',
          args: [],
          timeout: 5,
          onError: 'block',
        },
      ],
    }),
  );
  await expect(
    askSession(id, { text: 'private draft', attachments: [], comments: [], context: [] }),
  ).rejects.toThrow('blocked');
  expect(state.prompts).toHaveLength(0);
  expect(summarizeSessionTitle).not.toHaveBeenCalled();
});
