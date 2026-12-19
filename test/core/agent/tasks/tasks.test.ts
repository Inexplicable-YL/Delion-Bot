import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

const root = mkdtempSync(join(tmpdir(), 'delion-tasks-'));
const delivered: { parentId: string; notice: TaskNotice; wake: boolean }[] = [];
vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false, getAppPath: () => root },
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { loadPi } from '../../../../src/core/agent/pi';
import { locateBash } from '../../../../src/modules/terminal';
import { hostPorts } from '../../../../src/core/ports';
import {
  localBash,
  startBash,
  forgetFinishedTask,
  taskControls,
  taskHistory,
  taskOutputDirectory,
  trackTask,
  stopSessionTasks,
  stopTask,
  type TaskNotice,
  type TaskParent,
} from '../../../../src/core/agent/tasks/tasks';

const parent = (parentId: string): TaskParent => ({
  id: parentId,
  publish: () => {},
  deliver: async (notice, wake) => {
    delivered.push({ parentId, notice, wake });
  },
});

const shell = locateBash();
let tools: ToolDefinition[];
let run: ReturnType<typeof localBash>;
const tool = (name: string) => tools.find((item) => item.name === name)!;
const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text ?? '').join('');
const call = async (name: string, params: object) =>
  textOf(
    await tool(name).execute('call', params as never, undefined, undefined, undefined as never),
  );
const start = (command: string) => startBash(parent('parent'), command, run);
const noticeOf = async (taskId: string) => {
  await vi.waitFor(
    () => expect(delivered.some(({ notice }) => notice.details.taskId === taskId)).toBe(true),
    { timeout: 10_000 },
  );
  return delivered.find(({ notice }) => notice.details.taskId === taskId)!;
};

beforeEach(async () => {
  delivered.length = 0;
  const pi = await loadPi();
  run = localBash(pi.createLocalBashOperations({ shellPath: shell }), root);
  tools = taskControls(parent('parent'));
});

afterAll(() => {
  stopSessionTasks('parent');
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('首次打开任务日志目录时保留上次运行的日志', () => {
  const base = join(hostPorts().paths.userData(), 'background-tasks');
  const previous = join(base, 'previous-session');
  mkdirSync(previous, { recursive: true });
  const log = join(previous, 'old-task.log');
  writeFileSync(log, 'old output');
  expect(taskOutputDirectory('current-session')).toBe(join(base, 'current-session'));
  expect(existsSync(log)).toBe(true);
});

it('后台命令立即返回，结束后投递带输出末尾的通知', async () => {
  const taskId = start('sleep 0.2; echo 后台完成');
  expect(delivered).toHaveLength(0);
  const { parentId, notice, wake } = await noticeOf(taskId);
  expect(parentId).toBe('parent');
  expect(wake).toBe(true);
  expect(notice.details).toMatchObject({
    kind: 'bash',
    status: 'completed',
    label: 'sleep 0.2; echo 后台完成',
  });
  expect(notice.text).toContain('后台完成');
  expect(await call('task_output', { taskId })).toContain('Status: completed');
});

it('退出码非零记为失败，通知里带退出码', async () => {
  const taskId = start('echo 出错了; exit 3');
  const { notice } = await noticeOf(taskId);
  expect(notice.details).toMatchObject({ status: 'failed', exitCode: 3 });
  expect(notice.text).toContain('exit code 3');
  expect(notice.text).toContain('出错了');
});

it('长输出通知包含头尾和完整日志路径，task_output 仍按 offset 分段读', async () => {
  const taskId = start('seq 1 100000');
  const { notice } = await noticeOf(taskId);
  expect(notice.text).toContain('\n1\n2\n3\n');
  expect(notice.text).toContain('\n100000\n');
  expect(notice.text).not.toContain('\n99900\n');
  expect(Number(/(\d+) lines omitted/.exec(notice.text)![1])).toBe(99_960);
  expect(JSON.parse(await call('task_list', {}))).toContainEqual(
    expect.objectContaining({ taskId, output_truncated: false }),
  );
  const path = /^full_output_path: (.+)$/m.exec(notice.text)![1]!;
  const full = readFileSync(path, 'utf8');
  expect(full).toBe(Array.from({ length: 100_000 }, (_, index) => `${index + 1}\n`).join(''));

  const page = await tool('task_output').execute(
    'call',
    { taskId } as never,
    undefined,
    undefined,
    undefined as never,
  );
  expect(page.details).toMatchObject({ truncated: true });
  const head = textOf(page);
  expect(head).toContain(`full_output_path: ${path}`);
  const size = Number(/of (\d+)/.exec(head)![1]);
  expect(size).toBeGreaterThan(500_000);
  const tail = await call('task_output', { taskId, offset: size - 50 * 1024 });
  expect(tail).toContain('100000');
  expect(tail).toContain(`nextOffset: ${size}`);

  expect(head).toContain('Output (bytes 0–51200');
  expect(head).toMatch(/:\n1\n2\n3\n/);
  expect(await call('task_output', { taskId, offset: size })).toContain('(no output)');
});

it('pages through invalid UTF-8 without skipping the rest of the log', async () => {
  const taskId = startBash(parent('parent'), 'binary output', async (_command, options) => {
    options.onData(Buffer.alloc(60_000, 0x80));
    options.onData(Buffer.from('end of log'));
    return { status: 'completed', exitCode: 0 };
  });
  let offset = 0;
  let assembled = '';
  for (;;) {
    const text = await call('task_output', { taskId, wait: true, format: 'json' });
    const page = JSON.parse(text);
    expect(page.offset).toBe(offset);
    expect(page.nextOffset).toBeGreaterThan(offset);
    assembled += page.output;
    offset = page.nextOffset;
    if (!page.hasMore) {
      expect(offset).toBe(page.size);
      expect(assembled === readFileSync(page.full_output_path, 'utf8')).toBe(true);
      break;
    }
  }
  expect(assembled).toContain('\uFFFD');
  expect(assembled.endsWith('end of log')).toBe(true);
});

it('keeps UTF-8 boundaries and only advances the cursor for continuation reads', async () => {
  const content = '\u6c49\u5b57'.repeat(20_000);
  const taskId = startBash(parent('parent'), 'emit hanzi', async (_command, options) => {
    options.onData(Buffer.from(content));
    return { status: 'completed', exitCode: 0 };
  });
  const first = await call('task_output', { taskId, wait: true });
  const next = Number(/nextOffset: (\d+)/.exec(first)![1]);
  expect(first).not.toContain('\uFFFD');
  expect(next).toBeLessThanOrEqual(50 * 1024);
  expect(next).toBeGreaterThan(50 * 1024 - 4);
  expect(first).toContain(`Output (bytes 0–${next} of ${Buffer.byteLength(content)}):`);

  const explicit = await call('task_output', { taskId, offset: next });
  const following = Number(/nextOffset: (\d+)/.exec(explicit)![1]);
  expect(explicit).toContain(`Output (bytes ${next}–${following} of ${Buffer.byteLength(content)}`);
  const continued = await call('task_output', { taskId });
  expect(continued).toContain(
    `Output (bytes ${next}–${following} of ${Buffer.byteLength(content)}`,
  );
  expect(explicit).not.toContain('\uFFFD');
  expect(continued).not.toContain('\uFFFD');
});

it.each(['\n', '\r\n'])('跨输出块统计省略行数，末行无需换行（%j）', async (newline) => {
  const content = Array.from({ length: 100 }, (_, index) => `line ${index}`).join(newline);
  const taskId = startBash(parent('parent'), 'emit lines', async (_command, options) => {
    const data = Buffer.from(content);
    for (let index = 0; index < data.length; index += 7)
      options.onData(data.subarray(index, index + 7));
    return { status: 'completed', exitCode: 0 };
  });
  const { notice } = await noticeOf(taskId);
  expect(Number(/(\d+) lines omitted/.exec(notice.text)![1])).toBe(60);
  const path = /^full_output_path: (.+)$/m.exec(notice.text)![1]!;
  expect(readFileSync(path, 'utf8')).toBe(content);
});

it('task_stop 连同子进程一起结束，记为停止并照常投递', async () => {
  const taskId = start(
    `node -e 'console.log("child-pid: " + process.pid); setInterval(() => {}, 1000)'`,
  );
  const pid = await vi.waitFor(
    async () => {
      const output = await call('task_output', { taskId });
      const match = /child-pid: (\d+)/.exec(output);
      expect(match).not.toBeNull();
      const child = Number(match![1]);
      expect(() => process.kill(child, 0)).not.toThrow();
      return child;
    },
    { timeout: 5_000 },
  );
  await call('task_stop', { taskId });
  const { notice, wake } = await noticeOf(taskId);
  expect(notice.details.status).toBe('stopped');
  expect(wake).toBe(true);
  expect(await call('task_stop', { taskId })).toContain('The task has already finished');
  await vi.waitFor(
    () => expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
    { timeout: 5_000 },
  );
}, 15_000);

it('用户手动停止后通知并唤醒模型；归档删除时结束任务且不投递', async () => {
  const manual = start('sleep 30');
  stopTask(manual, 'user');
  const { notice, wake } = await noticeOf(manual);
  expect(wake).toBe(true);
  expect(notice.text).toContain('stopped it manually');

  const silent = start('sleep 30');
  stopSessionTasks('parent');
  await vi.waitFor(
    async () => expect(await call('task_output', { taskId: silent })).toContain('stopped'),
    {
      timeout: 10_000,
    },
  );
  expect(delivered.some(({ notice }) => notice.details.taskId === silent)).toBe(false);
}, 15_000);

it('别的会话的任务查不到', async () => {
  const taskId = start('echo 我的');
  const others = taskControls(parent('other'));
  await expect(
    others
      .find((item) => item.name === 'task_output')!
      .execute('call', { taskId } as never, undefined, undefined, undefined as never),
  ).rejects.toThrow('No such background task');
  await noticeOf(taskId);
});

it('retiring a finished task invalidates its pending completion notice', async () => {
  const entry = trackTask(
    {
      id: 'retire-me',
      parent: parent('parent'),
      kind: 'bash',
      label: 'old task',
      stop: () => {},
    },
    Promise.resolve({ status: 'completed' as const, exitCode: 0 }),
  );
  await entry.settled;
  expect(entry.completion?.collected).toBeUndefined();

  forgetFinishedTask('retire-me');

  expect(entry.completion?.collected).toBe(true);
  expect(taskHistory('parent').find((task) => task.id === 'retire-me')).toBeUndefined();
});

it('resumes a live log before a multibyte character split across writes', async () => {
  const bytes = Buffer.from('abc' + String.fromCodePoint(0x1f30d) + 'tail');
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const taskId = startBash(parent('parent'), 'split bytes', async (_command, options) => {
    options.onData(bytes.subarray(0, 5));
    await wait;
    options.onData(bytes.subarray(5));
    return { status: 'completed', exitCode: 0 };
  });
  try {
    await vi.waitFor(() =>
      expect(readFileSync(join(taskOutputDirectory('parent'), taskId + '.log')).length).toBe(5),
    );
    const first = await call('task_output', { taskId });
    expect(first).toContain('nextOffset: 3');
    expect(first).not.toContain('\uFFFD');
    const again = await call('task_output', { taskId });
    expect(again).toContain('nextOffset: 3');
  } finally {
    resume();
  }
  const next = await call('task_output', { taskId, wait: true });
  expect(next).toContain(String.fromCodePoint(0x1f30d) + 'tail');
  expect(next).toContain('nextOffset: ' + bytes.length);
});

it('distinguishes unread bytes from a truncated log in structured command pages', async () => {
  const taskId = startBash(parent('parent'), 'pages', async (_command, options) => {
    options.onData(Buffer.from('start' + String.fromCodePoint(0x1f30d) + 'end'));
    return { status: 'completed', exitCode: 0 };
  });
  const first = JSON.parse(
    await call('task_output', { taskId, wait: true, format: 'json', limit: 7 }),
  );
  expect(first).toMatchObject({
    taskId,
    output: 'start',
    offset: 0,
    nextOffset: 5,
    size: 12,
    hasMore: true,
    truncated: true,
    output_truncated: false,
    collected: true,
  });
  const last = JSON.parse(await call('task_output', { taskId, format: 'json' }));
  expect(last).toMatchObject({
    offset: 5,
    nextOffset: 12,
    hasMore: false,
    truncated: false,
    output_truncated: false,
  });
  expect(first.output + last.output).toBe('start' + String.fromCodePoint(0x1f30d) + 'end');
});

it('distinguishes an expired wait from a failed command without collecting the pending result', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const taskId = startBash(parent('parent'), 'fail later', async () => {
    await pending;
    return { status: 'failed', exitCode: 17, error: 'build failed', errorCode: 'BUILD_FAILED' };
  });
  try {
    const waiting = JSON.parse(
      await call('task_output', { taskId, wait: true, timeout: 0.01, format: 'json' }),
    );
    expect(waiting).toMatchObject({
      status: 'running',
      kind: 'bash',
      waitTimedOut: true,
      collected: false,
    });
  } finally {
    finish();
  }
  const failed = JSON.parse(await call('task_output', { taskId, wait: true, format: 'json' }));
  expect(failed).toMatchObject({
    status: 'failed',
    exitCode: 17,
    error: 'build failed',
    errorCode: 'BUILD_FAILED',
    waitTimedOut: false,
    collected: true,
  });
  expect(failed.durationMs).toBeGreaterThanOrEqual(0);
});

it('recovers a long subagent report page by page after a bounded completion notice', async () => {
  const reply = 'opening' + String.fromCodePoint(0x1f30d).repeat(30000) + 'closing';
  const taskId = 'report-pages';
  trackTask(
    { id: taskId, kind: 'subagent', label: 'inspect', parent: parent('parent'), stop: () => {} },
    Promise.resolve({ status: 'completed', reply }),
  );
  const { notice } = await noticeOf(taskId);
  expect(notice.text).toContain('opening');
  expect(notice.text).toContain('closing');
  expect(Buffer.byteLength(notice.text)).toBeLessThan(16000);
  let offset = 0;
  let assembled = '';
  do {
    const page = JSON.parse(await call('task_output', { taskId, format: 'json', offset }));
    expect(page.offset).toBe(offset);
    expect(page.nextOffset).toBeGreaterThan(offset);
    assembled += page.reply;
    offset = page.nextOffset;
    if (!page.hasMore) break;
  } while (offset < Buffer.byteLength(reply));
  expect(assembled).toBe(reply);
});

it('filters and pages historical tasks deterministically without collecting their reports', async () => {
  const owner = parent('task-history-page');
  const saved = ['third', 'first', 'second', 'ignored'].map((id) => ({
    id,
    kind: 'subagent' as const,
    label: id,
    status: id === 'ignored' ? ('failed' as const) : ('completed' as const),
    startedAt: id === 'third' ? 3 : 2,
    finishedAt: 4,
    exitCode: null,
    notified: false,
    collected: false,
    outputTruncated: false,
    cursor: 0,
  }));
  owner.listTaskRecords = () => saved;
  owner.recordState = vi.fn();
  const list = taskControls(owner).find((tool) => tool.name === 'task_list')!;
  const lookup = await list.execute(
    'lookup',
    { taskId: 'ignored' },
    undefined,
    undefined,
    undefined as never,
  );
  expect(lookup.details).toMatchObject({
    task: { taskId: 'ignored', status: 'failed', kind: 'subagent' },
  });
  const browse = await list.execute(
    'browse',
    { state: 'failed' },
    undefined,
    undefined,
    undefined as never,
  );
  expect(browse.details).toEqual({
    taskPage: [{ taskId: 'ignored', status: 'failed', kind: 'subagent' }],
  });
  const bounded = await list.execute(
    'page',
    { kind: 'subagent', state: 'completed', limit: 1 },
    undefined,
    undefined,
    undefined as never,
  );
  expect(bounded.details).toEqual({
    truncated: true,
    taskPage: [{ taskId: 'third', status: 'completed', kind: 'subagent' }],
  });
  const page = async (offset: number, filters: object = {}) =>
    JSON.parse(
      textOf(
        await list.execute(
          'list',
          { kind: 'subagent', state: 'completed', limit: 2, offset, ...filters },
          undefined,
          undefined,
          undefined as never,
        ),
      ),
    );
  const first = await page(0);
  expect(first).toMatchObject({
    total: 3,
    tasks: [{ taskId: 'third' }, { taskId: 'first' }],
    nextOffset: 2,
  });
  const last = await page(first.nextOffset);
  expect(last).toMatchObject({ total: 3, tasks: [{ taskId: 'second', collected: false }] });
  expect(last.nextOffset).toBeUndefined();
  const unread = await page(0, { unreadOnly: true });
  saved[0]!.collected = true;
  saved[1]!.collected = true;
  const remaining = await page(0, { unreadOnly: true, cursor: unread.nextCursor });
  expect(remaining.tasks).toMatchObject([{ taskId: 'second' }]);
  expect(remaining.nextCursor).toBeUndefined();
  saved[1]!.collected = false;
  saved[1]!.notified = true;
  expect(await page(0, { unreadOnly: true })).toMatchObject([
    { taskId: 'first' },
    { taskId: 'second' },
  ]);
  expect(await page(0, { unreadOnly: true, notified: false })).toMatchObject([
    { taskId: 'second' },
  ]);
  expect(await page(0, { taskId: 'third' })).toMatchObject([{ taskId: 'third', collected: true }]);
  expect(await page(0, { taskId: 'unknown' })).toEqual([]);
  expect(owner.recordState).not.toHaveBeenCalled();
});

it('distinguishes a missing log from an empty command and preserves its pending notification', async () => {
  const owner = parent('lost-log');
  const empty = join(root, 'empty-output.log');
  writeFileSync(empty, '');
  owner.readTaskRecord = (id) => ({
    id,
    kind: 'bash',
    label: 'test',
    status: 'completed',
    startedAt: 1,
    finishedAt: 2,
    exitCode: 0,
    notified: false,
    collected: false,
    outputTruncated: false,
    cursor: 0,
    full_output_path: id === 'empty' ? empty : join(root, 'unavailable.log'),
  });
  owner.recordState = vi.fn();
  const output = taskControls(owner).find((tool) => tool.name === 'task_output')!;
  const read = async (taskId: string) =>
    JSON.parse(
      textOf(
        await output.execute(
          'read',
          { taskId, format: 'json' },
          undefined,
          undefined,
          undefined as never,
        ),
      ),
    );
  expect(await read('missing')).toMatchObject({
    outputUnavailable: true,
    truncated: true,
    status: 'completed',
    exitCode: 0,
    collected: false,
  });
  expect(owner.recordState).not.toHaveBeenCalled();
  expect(await read('empty')).toMatchObject({
    output: '',
    size: 0,
    collected: true,
    truncated: false,
  });
  expect(owner.recordState).toHaveBeenCalledWith('empty', { cursor: 0, collected: true });
});

it('pages large task metadata by encoded size and keeps stable ids for continuation', async () => {
  const owner = parent('large-task-history');
  const saved = Array.from({ length: 80 }, (_, i) => ({
    id: String(i),
    kind: 'bash' as const,
    label: 'build ' + '\u{1F680}'.repeat(1000) + ' end',
    status: 'failed' as const,
    startedAt: 100 - i,
    finishedAt: 200,
    exitCode: 1,
    error: 'details'.repeat(1000),
    notified: false,
    collected: false,
    outputTruncated: false,
    cursor: 0,
  }));
  owner.listTaskRecords = () => saved;
  const list = taskControls(owner).find((tool) => tool.name === 'task_list')!;
  const ids: string[] = [];
  let offset = 0;
  while (ids.length < saved.length) {
    const result = await list.execute(
      'list',
      { offset, limit: 100 },
      undefined,
      undefined,
      undefined as never,
    );
    const raw = textOf(result);
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(32 * 1024);
    const page = JSON.parse(raw) as {
      tasks: { taskId: string; previewTruncated: boolean; label: string }[];
      nextOffset?: number;
      total: number;
    };
    expect(page.total).toBe(saved.length);
    expect(page.tasks.length).toBeGreaterThan(0);
    for (const task of page.tasks) {
      expect(task.previewTruncated).toBe(true);
      expect(task.label.endsWith(' end')).toBe(true);
      expect(task.label.isWellFormed()).toBe(true);
      ids.push(task.taskId);
    }
    if (page.nextOffset === undefined) break;
    expect(page.nextOffset).toBe(ids.length);
    offset = page.nextOffset;
  }
  expect(ids).toEqual(saved.map((task) => task.id));
});
