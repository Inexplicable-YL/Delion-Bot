import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { HelperExecOptions, HelperExecResult } from '../../../src/core/remote/helper';

const root = mkdtempSync(join(tmpdir(), 'delion-remote-tasks-'));
const helper = vi.hoisted(() => ({
  execs: [] as {
    command: string;
    options: HelperExecOptions;
    finish: (result: HelperExecResult) => void;
  }[],
  cancelled: [] as string[],
}));
const delivered: TaskNotice[] = [];
vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false, getAppPath: () => root },
}));
vi.mock('../../../src/core/remote/helper', () => ({
  helperSession: () => ({
    exec: (command: string, options: HelperExecOptions) =>
      new Promise<HelperExecResult>((finish) => helper.execs.push({ command, options, finish })),
    async cancelTask(id: string) {
      helper.cancelled.push(id);
      const exec = helper.execs.find(({ options }) => options.id === id);
      setTimeout(() => exec?.finish({ code: -1, state: 'cancelled', lost: 0 }), 50);
    },
  }),
}));
vi.mock('../../../src/core/remote/watch', () => ({ syncRemoteWatch: () => {} }));

import {
  startBash,
  stopAllTasks,
  taskControls,
  type TaskNotice,
  type TaskParent,
} from '../../../src/core/agent/tasks';
import { remoteBackend } from '../../../src/core/remote/operations';
import { provideTestHostPorts } from '../host-mock';

provideTestHostPorts({ paths: { userData: () => root } });

const cwd = '/root/proj';
let tools: ToolDefinition[];
const call = (name: string, params: object) =>
  tools
    .find((tool) => tool.name === name)!
    .execute('call', params as never, undefined, undefined, undefined as never);
const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text ?? '').join('');
const lastExec = async () => {
  await vi.waitFor(() => expect(helper.execs.length).toBeGreaterThan(0));
  return helper.execs.at(-1)!;
};
const parent: TaskParent = {
  id: 'parent',
  publish: () => {},
  deliver: async (notice) => {
    delivered.push(notice);
  },
};
const remote = remoteBackend({ host: 'root@10.0.0.5', keyPath: null });
const start = (command: string) =>
  startBash(parent, command, undefined, (command, options) =>
    remote.runInBackground(command, cwd, options),
  );

beforeEach(() => {
  helper.execs.length = 0;
  helper.cancelled.length = 0;
  delivered.length = 0;
  tools = taskControls(parent);
});

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

it('后台 bash 是 helper 任务：输出进日志，退出码映射成任务结果', async () => {
  const taskId = start('make build');
  const exec = await lastExec();
  expect(exec.options).toMatchObject({ cwd, id: expect.any(String) });
  exec.options.onData!(Buffer.from('编译失败\n'));
  exec.finish({ code: 2, state: 'exited', lost: 0 });
  await vi.waitFor(() => expect(delivered).toHaveLength(1));
  expect(delivered[0]!.details).toMatchObject({
    taskId,
    kind: 'bash',
    status: 'failed',
    exitCode: 2,
  });
  expect(delivered[0]!.text).toContain('编译失败');
  expect(textOf(await call('task_output', { taskId }))).toContain('编译失败');
});

it('task_stop 用同一个任务 id 让 helper 取消，记为停止', async () => {
  const taskId = start('pnpm dev');
  const exec = await lastExec();
  expect(textOf(await call('task_stop', { taskId }))).toContain('Stopped');
  expect(helper.cancelled).toEqual([exec.options.id]);
  await vi.waitFor(() => expect(delivered).toHaveLength(1));
  expect(delivered[0]!.details.status).toBe('stopped');
});

it('退出应用时等 helper 报回取消后才返回，且不投递通知', async () => {
  start('pnpm dev');
  const exec = await lastExec();
  let settled = false;
  const stopping = stopAllTasks().then(() => (settled = true));
  expect(helper.cancelled).toEqual([exec.options.id]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(settled).toBe(false);
  await stopping;
  expect(delivered).toHaveLength(0);
});
