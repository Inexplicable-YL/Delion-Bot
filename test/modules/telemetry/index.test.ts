import { channel } from 'node:diagnostics_channel';
import type { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordTurnResult, telemetryModule } from '../../../src/modules/telemetry';

const fake = vi.hoisted(() => ({
  quit: vi.fn(),
  send: vi.fn(),
  app: undefined as EventEmitter | undefined,
  worker: undefined as EventEmitter | undefined,
}));
vi.mock('node:worker_threads', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  return {
    ...original,
    Worker: class extends EventEmitter {
      constructor() {
        super();
        fake.worker = this;
      }
      postMessage = fake.send;
      unref() {}
    },
  };
});
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  fake.app = Object.assign(new EventEmitter(), { quit: fake.quit });
  return { app: fake.app };
});

let stop: (() => void) | void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NISYRO_TELEMETRY_URL', 'https://test.invalid/v1/usage');
  vi.stubEnv('NISYRO_DISABLE_TELEMETRY', '0');
  vi.stubEnv('DO_NOT_TRACK', '0');
});
afterEach(() => {
  stop?.();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
function quitting(defaultPrevented = false) {
  const event = { defaultPrevented, preventDefault: vi.fn() };
  fake.app!.emit('before-quit', event);
  return event.preventDefault;
}
it('等待已提交给工作线程的事件落盘，不等待网络上传', () => {
  stop = telemetryModule.start?.();
  expect(fake.send).toHaveBeenCalledTimes(2);
  expect(quitting(true)).not.toHaveBeenCalled();
  expect(quitting()).toHaveBeenCalledTimes(1);
  fake.worker!.emit('message', 'recorded');
  expect(fake.quit).not.toHaveBeenCalled();
  fake.worker!.emit('message', 'recorded');
  expect(fake.quit).toHaveBeenCalledTimes(1);
  expect(quitting()).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5000);
  expect(fake.quit).toHaveBeenCalledTimes(1);
});
it('工作线程无响应时限制消息积压和退出等待时间', () => {
  stop = telemetryModule.start?.();
  for (let i = 0; i < 1000; i++) fake.app!.emit('activate');
  expect(fake.send).toHaveBeenCalledTimes(256);
  expect(quitting()).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1500);
  expect(fake.quit).toHaveBeenCalledTimes(1);
});
it('环境变量禁止采集时不向工作线程投递事件，也不延迟退出', () => {
  vi.stubEnv('DO_NOT_TRACK', '1');
  stop = telemetryModule.start?.();
  expect(fake.send).not.toHaveBeenCalled();
  expect(quitting()).not.toHaveBeenCalled();
});

it('只把已开启的会话结果枚举交给工作线程', () => {
  stop = telemetryModule.start?.();
  fake.send.mockClear();
  recordTurnResult('failed');
  fake.worker!.emit('message', { id: 0, status: { full: true, blocked: false } });
  recordTurnResult('completed');
  fake.worker!.emit('message', { id: 1, status: { full: false, blocked: false } });
  recordTurnResult('failed');
  fake.app!.emit('activate');
  expect(fake.send.mock.calls).toEqual([
    [{ event: { name: 'turn_result', value: 'completed' } }],
    [{ event: { name: 'app_open', value: 'activate' } }],
  ]);
});

it('设置查询超时或工作线程返回错误时及时拒绝', async () => {
  stop = telemetryModule.start?.();
  const statusPromise = telemetryModule.ipc?.call('status', undefined);
  expect(statusPromise).toBeDefined();
  vi.advanceTimersByTime(5000);
  await expect(statusPromise!).rejects.toThrow();

  const changePromise = telemetryModule.ipc?.call('change', { full: false });
  const callArgs = fake.send.mock.calls.at(-1)?.[0] as { id: number };
  fake.worker!.emit('message', { id: callArgs.id, error: true });
  await expect(changePromise!).rejects.toThrow();
});

it('postMessage 异常与畸形诊断频道消息不会向主进程抛错', () => {
  stop = telemetryModule.start?.();
  fake.worker!.emit('message', { id: 0, status: { full: true, blocked: false } });
  expect(() => channel('nisyro.agent.program.execution').publish({ bad: true })).not.toThrow();
  expect(() => channel('nisyro.agent.turn.report').publish('invalid')).not.toThrow();
  fake.send.mockImplementationOnce(() => {
    throw new Error('worker crashed');
  });
  expect(() => fake.app!.emit('activate')).not.toThrow();
  expect(() => recordTurnResult('failed')).not.toThrow();
});
