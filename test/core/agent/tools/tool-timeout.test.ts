import { afterEach, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { bindToolTimeout } from '../../../../src/core/agent/tools/tool-timeout';
import {
  clampTimeout,
  deadline,
  runWithDeadline,
  timeoutOf,
} from '../../../../src/core/agent/tools/timeout';
import { withWebTimeout } from '../../../../src/core/capabilities/web-timeout';
import { hostPorts, requestApproval, type Approval } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';

afterEach(() => vi.useRealTimers());

const result = { content: [{ type: 'text' as const, text: 'done' }], details: undefined };
const tool = (execute: ToolDefinition['execute']): ToolDefinition => ({
  name: 'test',
  label: 'test',
  description: 'test',
  parameters: { type: 'object', properties: {} } as ToolDefinition['parameters'],
  execute,
});
const call = (definition: ToolDefinition, signal?: AbortSignal) =>
  definition.execute('id', {}, signal, undefined, undefined as never);

it('超时只取消派生信号，等工具清理退出后返回结构化错误', async () => {
  vi.useFakeTimers();
  const upstream = new AbortController();
  const done = Promise.withResolvers<typeof result>();
  let signal: AbortSignal | undefined;
  const pending = call(
    bindToolTimeout({
      ...tool(async (_id, _args, value) => {
        signal = value;
        return done.promise;
      }),
      timeoutMs: 30,
    }),
    upstream.signal,
  );
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(30);
  expect(signal!.aborted).toBe(true);
  expect(upstream.signal.aborted).toBe(false);
  expect(settled).toBe(false);
  done.resolve(result);
  await expect(pending).resolves.toMatchObject({
    isError: true,
    details: { error: { code: 'TOOL_TIMEOUT', timeoutMs: 30 } },
  });
  expect(vi.getTimerCount()).toBe(0);
});

it('上游先取消时保留原始原因，不能被随后到期的本地计时器改成超时', async () => {
  vi.useFakeTimers();
  const upstream = new AbortController();
  const done = Promise.withResolvers<typeof result>();
  const pending = call(
    bindToolTimeout({ ...tool(async () => done.promise), timeoutMs: 30 }),
    upstream.signal,
  );
  upstream.abort(new Error('user cancelled'));
  await vi.advanceTimersByTimeAsync(40);
  done.resolve(result);
  await expect(pending).resolves.toBe(result);
  using outer = deadline(undefined, 10, 'OUTER');
  using inner = deadline(outer.signal, 20, 'INNER');
  await vi.advanceTimersByTimeAsync(20);
  expect(timeoutOf(inner.signal, 'INNER')).toBeUndefined();
  expect(timeoutOf(inner.signal, 'OUTER')).toMatchObject({ timeoutMs: 10 });
});

it('未声明预算的工具保持原样，外部预算必须为正有限数且受上限约束', () => {
  const definition = tool(async () => result);
  expect(bindToolTimeout(definition)).toBe(definition);
  expect(clampTimeout(undefined, 120, 600)).toBe(120);
  expect(clampTimeout(900, 120, 600)).toBe(600);
  for (const value of [0, -1, NaN, Infinity]) expect(() => clampTimeout(value, 120, 600)).toThrow();
});

it('异步工作结束前保留超时计时器', async () => {
  vi.useFakeTimers();
  const done = Promise.withResolvers<void>();
  const pending = runWithDeadline(undefined, 30, 'WEB_TIMEOUT', async (signal) => {
    await done.promise;
    return timeoutOf(signal, 'WEB_TIMEOUT');
  });
  await vi.advanceTimersByTimeAsync(30);
  done.resolve();
  await expect(pending).resolves.toMatchObject({ timeoutMs: 30 });
});

it('用户审批暂停外层和网络内层预算，返回后只恢复剩余执行时间', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const approval = Promise.withResolvers<Approval>();
  const done = Promise.withResolvers<typeof result>();
  const approve = vi.fn(async () => approval.promise);
  provideTestHostPorts({ desktop: { ...hostPorts().desktop, approve } });
  let executionSignal: AbortSignal | undefined;
  const pending = call(
    bindToolTimeout({
      ...tool(async (_id, _args, signal) =>
        withWebTimeout(signal, async (signal) => {
          executionSignal = signal;
          await new Promise((resolve) => setTimeout(resolve, 20));
          await requestApproval({
            kind: 'tool',
            session: 'test',
            title: 'test',
            fields: [],
            signal,
          });
          return done.promise;
        }),
      ),
      timeoutMs: 100,
    }),
  );
  await vi.advanceTimersByTimeAsync(20);
  expect(approve).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(executionSignal!.aborted).toBe(false);
  approval.resolve({ approved: true });
  await vi.advanceTimersByTimeAsync(79);
  expect(executionSignal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(executionSignal!.aborted).toBe(true);
  done.resolve(result);
  await expect(pending).resolves.toMatchObject({
    isError: true,
    details: { error: { code: 'TOOL_TIMEOUT', timeoutMs: 100 } },
  });
  expect(vi.getTimerCount()).toBe(0);
});

it('等待用户时仍可取消，并且不会暂停另一条并行工具调用的预算', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  const approval = Promise.withResolvers<Approval>();
  provideTestHostPorts({
    desktop: { ...hostPorts().desktop, approve: async () => approval.promise },
  });
  const controller = new AbortController();
  let waitingSignal: AbortSignal | undefined;
  const waiting = call(
    bindToolTimeout({
      ...tool(async (_id, _args, signal) => {
        waitingSignal = signal;
        const decision = await requestApproval({
          kind: 'tool',
          session: 'test',
          title: 'test',
          fields: [],
          signal: signal!,
        });
        expect(decision).toEqual({ approved: false, reason: 'cancelled' });
        signal!.throwIfAborted();
        return result;
      }),
      timeoutMs: 30,
    }),
    controller.signal,
  );
  const rejected = expect(waiting).rejects.toThrow('cancelled');
  const done = Promise.withResolvers<typeof result>();
  let activeSignal: AbortSignal | undefined;
  const active = call(
    bindToolTimeout({
      ...tool(async (_id, _args, signal) => {
        activeSignal = signal;
        return done.promise;
      }),
      timeoutMs: 30,
    }),
  );
  await vi.advanceTimersByTimeAsync(30);
  expect(waitingSignal!.aborted).toBe(false);
  expect(activeSignal!.aborted).toBe(true);
  controller.abort(new Error('cancelled'));
  expect(waitingSignal!.aborted).toBe(true);
  done.resolve(result);
  await rejected;
  approval.resolve({ approved: true });
  await expect(active).resolves.toMatchObject({ isError: true });
});

it('模型可延长 web 执行预算，底层请求不再被固定时限截断，调度参数不传给服务端', async () => {
  vi.useFakeTimers();
  let providerSignal: AbortSignal | undefined;
  const execute = vi.fn<ToolDefinition['execute']>(async (_id, _args, signal) =>
    withWebTimeout(signal, async (signal) => {
      providerSignal = signal;
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
      return result;
    }),
  );
  const definition = bindToolTimeout({
    ...tool(execute),
    timeoutMs: 120_000,
    exposeTimeoutArgument: true,
  });
  const pending = definition.execute(
    'id',
    { query: 'test', toolTimeout: 180 },
    undefined,
    undefined,
    undefined as never,
  );
  await vi.advanceTimersByTimeAsync(120_000);
  expect(providerSignal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(pending).resolves.toMatchObject({ details: { error: { timeoutMs: 180_000 } } });
  expect(execute.mock.calls[0]![1]).toEqual({ query: 'test' });
});

it('原始工具已有同名参数时保留它，仅剥离独立的调度预算', async () => {
  const execute = vi.fn<ToolDefinition['execute']>(async () => result);
  const definition = bindToolTimeout({
    ...tool(execute),
    parameters: {
      type: 'object',
      properties: { toolTimeout: { type: 'string' } },
      additionalProperties: false,
    } as ToolDefinition['parameters'],
    timeoutMs: 120_000,
    exposeTimeoutArgument: true,
  });
  await definition.execute(
    'id',
    { toolTimeout: 'provider-value', _toolTimeout: 10 },
    undefined,
    undefined,
    undefined as never,
  );
  expect(execute.mock.calls[0]![1]).toEqual({ toolTimeout: 'provider-value' });
});

it('第三方工具保持原 schema，不注入也不剥离同名的服务端参数', async () => {
  const execute = vi.fn<ToolDefinition['execute']>(async () => result);
  const parameters = {
    type: 'object',
    properties: { toolTimeout: { type: 'string' } },
    additionalProperties: false,
  } as ToolDefinition['parameters'];
  const definition = bindToolTimeout({ ...tool(execute), parameters, timeoutMs: 120_000 });
  expect(definition.parameters).toBe(parameters);
  await definition.execute(
    'id',
    { toolTimeout: 'provider-value' },
    undefined,
    undefined,
    undefined as never,
  );
  expect(execute.mock.calls[0]![1]).toEqual({ toolTimeout: 'provider-value' });
});
