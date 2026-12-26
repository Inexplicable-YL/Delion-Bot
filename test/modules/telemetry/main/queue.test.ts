import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { telemetryContract } from '../../../../src/modules/telemetry/contract';
import { eventSchema, destination } from '../../../../src/modules/telemetry/main/events';
import { maxBatchAgeMs, UploadQueue } from '../../../../src/modules/telemetry/main/queue';

const url = 'https://test.invalid/v1/usage';
const event = { name: 'app_open', value: 'launch' } as const;
const env = { NISYRO_TELEMETRY_URL: url };
let directory: string;
let path: string;
let queue: UploadQueue;
const send = vi.fn<typeof fetch>();
const session = { name: 'turn_result', value: 'completed' } as const;
function body(i = 0) {
  return JSON.parse(String(send.mock.calls[i]![1]!.body)) as {
    install_id: string;
    batch_id: string;
    events: unknown[];
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  directory = mkdtempSync(join(tmpdir(), 'nisyro-telemetry-'));
  path = join(directory, 'telemetry.db');
  send.mockReset().mockImplementation(async () => new Response(null, { status: 202 }));
  queue = new UploadQueue(path, env, send);
});
afterEach(() => {
  queue.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

it('默认发送全部枚举，关闭后只发送基础事件，再次开启沿用安装标识', async () => {
  expect(queue.status()).toMatchObject({ full: true, initialized: false });
  expect(
    telemetryContract.procedures.change.input.safeParse({ full: true, session_id: 'private' })
      .success,
  ).toBe(false);
  queue.track(event);
  queue.track(session);
  await vi.advanceTimersByTimeAsync(2000);
  expect(body().events).toEqual([event]);
  expect(body(1).events).toEqual([session]);
  const id = body().install_id;
  expect(body(1).install_id).toBe(id);
  queue.track(session);
  queue.change({ full: false });
  queue.close();
  queue = new UploadQueue(path, env, send);
  expect(queue.status().full).toBe(false);
  const startup = { name: 'startup', value: 'over_5s' } as const;
  const crash = { name: 'renderer_exit', value: 'oom' } as const;
  queue.track(startup);
  queue.track(session);
  queue.track(crash);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(body(2).events).toEqual([startup, crash]);
  queue.change({ full: true });
  queue.track(session);
  await vi.advanceTimersByTimeAsync(2000);
  expect(body(3)).toMatchObject({ events: [session], install_id: id });
});

it('无地址时可保存开关且不生成标识，更换接收端时不转发旧批次', async () => {
  queue.close();
  queue = new UploadQueue(path, {}, send);
  queue.change({ full: false });
  queue.track(event);
  expect(queue.status().initialized).toBe(false);
  queue.close();
  queue = new UploadQueue(path, env, send);
  queue.track(event);
  queue.close();
  queue = new UploadQueue(path, { NISYRO_TELEMETRY_URL: 'https://other.invalid/v1/usage' }, send);
  expect(queue.status().full).toBe(false);
  queue.track(session);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).not.toHaveBeenCalled();
});

it.each(['NISYRO_DISABLE_TELEMETRY', 'DO_NOT_TRACK'])(
  '环境变量 %s 阻止新事件和历史补发',
  async (key) => {
    queue.track(event);
    queue.track(session);
    queue.close();
    queue = new UploadQueue(path, { ...env, [key]: 'true' }, send);
    expect(queue.change({ full: false }).full).toBe(true);
    queue.track(session);
    expect(queue.status().blocked).toBe(true);
    queue.track(event);
    await vi.advanceTimersByTimeAsync(5000);
    queue.close();
    queue = new UploadQueue(path, env, send);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).not.toHaveBeenCalled();
  },
);

it('拒绝未列出的字段、错误枚举、凭据、明文公网地址和重定向', async () => {
  for (const key of [
    'path',
    'prompt',
    'session_id',
    'plugin',
    'model',
    'name_extra',
    'error',
    'install_id',
  ]) {
    const bad = { ...event, [key]: 'do not send' };
    expect(eventSchema.safeParse(bad).success).toBe(false);
    expect(eventSchema.safeParse({ ...session, [key]: 'private' }).success).toBe(false);
  }
  expect(eventSchema.safeParse({ ...event, value: 'oom' }).success).toBe(false);
  for (const endpoint of [
    undefined,
    'http://example.org/v1/usage',
    url + '?token=x',
    'https://a:b@test.invalid/v1/usage',
  ])
    expect(destination(endpoint)).toBeNull();
  const bad = { ...event, path: 'do not send' };
  queue.track(bad);
  queue.track(event);
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    url,
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Nisyro' },
    }),
  );
  expect(body()).toEqual({
    install_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
    batch_id: expect.any(String),
    events: [event, event],
  });
});

it('崩溃窗口保留原批次，新记录另发，重置清除旧队列并更换标识', async () => {
  send.mockImplementationOnce(() => new Promise(() => {}));
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1000);
  const first = body();
  queue.close();
  queue = new UploadQueue(path, env, send);
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1100);
  expect(body(1)).toEqual(first);
  expect(body(2).batch_id).not.toBe(first.batch_id);
  expect(body(2).install_id).toBe(first.install_id);
  queue.track(event);
  queue.reset();
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1200);
  expect(body(3).install_id).not.toBe(first.install_id);
  expect(body(3).events).toEqual([event]);
});

it('关闭通道中断在途请求，其他通道保留', async () => {
  send.mockImplementationOnce(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  queue.track(session);
  queue.track({ name: 'startup', value: '2_to_5s' });
  await vi.advanceTimersByTimeAsync(1000);
  queue.change({ full: false });
  await vi.advanceTimersByTimeAsync(3000);
  expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  expect(body(1).events).toEqual([{ name: 'startup', value: '2_to_5s' }]);
});

it('每次尝试的网络超时为三秒，退避次数跨重启保留，达到上限后丢弃', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  send.mockRejectedValue(new Error('network'));
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1000);
  expect(timeout).toHaveBeenCalledWith(3000);
  for (const [index, seconds] of [1, 2, 4, 8, 16].entries()) {
    queue.close();
    queue = new UploadQueue(path, env, send);
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(send).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(body(index + 1)).toEqual(body());
  }
  await vi.advanceTimersByTimeAsync(120000);
  expect(send).toHaveBeenCalledTimes(6);
});

it('限量和分批边界在重启后保持，磁盘内容再次校验', async () => {
  for (let i = 0; i < 260; i++) queue.track(event);
  queue.close();
  queue = new UploadQueue(path, env, send);
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenCalledTimes(8);
  for (let i = 0; i < 8; i++) expect(body(i).events).toHaveLength(32);
  queue.track(event);
  queue.close();
  const db = new DatabaseSync(path);
  db.exec(`UPDATE telemetry SET state=json_set(state,'$.batches[0].events[0].text','private')`);
  db.close();
  queue = new UploadQueue(path, env, send);
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenCalledTimes(8);
  expect(queue.status().full).toBe(true);
});

it('永久 4xx 直接丢弃不再重试，429 Retry-After 冷却整个队列', async () => {
  send.mockResolvedValueOnce(new Response(null, { status: 400 }));
  queue.track(event);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60000);
  expect(send).toHaveBeenCalledTimes(1);

  send.mockReset();
  send
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
    .mockResolvedValue(new Response(null, { status: 202 }));
  queue.track(event);
  queue.track(session);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(9999);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10);
  expect(send).toHaveBeenCalledTimes(3);
});

it('损坏的本地状态自动恢复为空队列，过期批次会被清理', async () => {
  queue.close();
  const db = new DatabaseSync(path);
  db.exec(`UPDATE telemetry SET state='{not-valid-json'`);
  db.close();
  queue = new UploadQueue(path, env, send);
  expect(queue.status()).toMatchObject({ full: true, initialized: false });

  queue.track(event);
  queue.close();
  const oldCreatedAt = Date.now() - maxBatchAgeMs - 1000;
  const db2 = new DatabaseSync(path);
  db2.exec(`UPDATE telemetry SET state=json_set(state,'$.batches[0].createdAt',${oldCreatedAt})`);
  db2.close();
  queue = new UploadQueue(path, env, send);
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).not.toHaveBeenCalled();
});

it('凑满 32 条立即封批发送并缓存服务端 PoW 难度', async () => {
  send
    .mockResolvedValueOnce(
      new Response(null, { status: 428, headers: { 'X-Usage-Difficulty': '4' } }),
    )
    .mockResolvedValue(new Response(null, { status: 202 }));
  for (let i = 0; i < 32; i++) queue.track(event);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(body(0).events).toHaveLength(32);

  queue.track(session);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(3);
  const thirdHeaders = send.mock.calls[2]![1]!.headers as Record<string, string>;
  expect(thirdHeaders['X-Usage-Work']).toMatch(/^\d+$/);
});
