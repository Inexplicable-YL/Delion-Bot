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

it('轮次报告发送到 /v1/turns，关闭开关时一并中断并清理', async () => {
  const sampleTurn = {
    source: 'direct' as const,
    outcome: 'completed' as const,
    eval_outcome: 'delivered' as const,
    read_only: false,
    provider: 'openai',
    api: 'openai-responses',
    model: 'gpt-5',
    context_window: 128000,
    duration_ms: 1000,
    first_event_ms: 100,
    first_reply_ms: 200,
    first_action_ms: 300,
    model_ms: 700,
    tools_ms: 200,
    retry_ms: 0,
    compaction_ms: 0,
    idle_ms: 100,
    overlap_ms: 50,
    steps: 2,
    tokens: {
      input: 100,
      output: 50,
      cache_read: 400,
      cache_write: 0,
      prompt: 500,
      total: 550,
      discarded: 0,
      compaction_input: 0,
      compaction_output: 0,
      peak_context: 500,
    },
    requests: {
      total: 1,
      completed: 1,
      failed: 0,
      retried: 0,
      truncated: 0,
      request_bytes: 1200,
      largest_request_bytes: 1200,
      text_chars: 120,
      thinking_chars: 0,
      tool_arg_chars: 40,
      compaction_runs: 0,
      compaction_failed: 0,
      compaction_released_tokens: 0,
    },
    tools: {
      total: 1,
      top_level: 1,
      nested: 0,
      completed: 1,
      failed: 0,
      denied: 0,
      interrupted: 0,
      max_concurrent: 1,
      busy_ms: 200,
      combined_ms: 200,
      max_consecutive_failures: 0,
      invalid_arguments: 0,
      arg_bytes: 40,
      result_bytes: 120,
      by_tool: [
        {
          name: 'read',
          category: 'read' as const,
          calls: 1,
          nested: 0,
          failed: 0,
          denied: 0,
          duration_ms: 200,
          input_bytes: 40,
          output_bytes: 120,
        },
      ],
      sequence: [{ tool: 'read', count: 1, parallel: false, ptc: false, ok: true }],
    },
    ptc: {
      runs: 0,
      completed: 0,
      failed: 0,
      batches: 0,
      child_calls: 0,
      parallel_children: 0,
      serial_children: 0,
      arg_bytes: 0,
      reply_bytes: 0,
      output_bytes: 0,
      elapsed_ms: 0,
    },
    edits: {
      edit_calls: 0,
      edit_succeeded: 0,
      write_calls: 0,
      write_succeeded: 0,
      input_bytes: 0,
      output_bytes: 0,
      added_lines: 0,
      removed_lines: 0,
      files_touched: 0,
    },
    errors: [],
  };

  queue.trackTurn(sampleTurn);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toBe('https://test.invalid/v1/turns');
  const sentBody = JSON.parse(String(send.mock.calls[0]![1]!.body)) as { turns: unknown[] };
  expect(sentBody.turns).toHaveLength(1);

  queue.trackTurn(sampleTurn);
  queue.change({ full: false });
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledTimes(1);
});

it('合并尚未尝试的小批次，同时保留已失败批次的 batch_id 幂等键', async () => {
  queue.close();
  const db = new DatabaseSync(path);
  const now = Date.now();
  const seeded = {
    install: '01234567-0000-4000-a000-000000000001',
    destination: url,
    full: true,
    batches: [
      {
        id: '11111111-0000-4000-a000-000000000001',
        channel: 'basic',
        events: [event],
        sealed: true,
        failures: 1,
        due: now + 500,
        createdAt: now,
      },
      {
        id: '22222222-0000-4000-a000-000000000002',
        channel: 'basic',
        events: [event],
        sealed: false,
        failures: 0,
        due: now + 1000,
        createdAt: now,
      },
      {
        id: '33333333-0000-4000-a000-000000000003',
        channel: 'basic',
        events: [{ name: 'startup', value: 'under_2s' }],
        sealed: false,
        failures: 0,
        due: now + 1500,
        createdAt: now,
      },
    ],
  };
  db.prepare('INSERT OR REPLACE INTO telemetry VALUES(1,?)').run(JSON.stringify(seeded));
  db.close();
  queue = new UploadQueue(path, env, send);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(body(0).batch_id).toBe('11111111-0000-4000-a000-000000000001');
  expect(body(0).events).toHaveLength(1);
  expect(body(1).batch_id).toBe('22222222-0000-4000-a000-000000000002');
  expect(body(1).events).toEqual([event, { name: 'startup', value: 'under_2s' }]);
});

it('Turn 批次支持最多 8 条合并并在超出字节预算时自动切分', async () => {
  const makeTurn = (snippetLen: number) => ({
    source: 'direct' as const,
    outcome: 'failed' as const,
    eval_outcome: 'failed' as const,
    read_only: false,
    provider: 'openai',
    api: 'openai-responses',
    model: 'gpt-5',
    context_window: 128000,
    duration_ms: 1000,
    first_event_ms: 100,
    first_reply_ms: 200,
    first_action_ms: 300,
    model_ms: 700,
    tools_ms: 200,
    retry_ms: 0,
    compaction_ms: 0,
    idle_ms: 100,
    overlap_ms: 0,
    steps: 1,
    tokens: {
      input: 10,
      output: 10,
      cache_read: 0,
      cache_write: 0,
      prompt: 10,
      total: 20,
      discarded: 0,
      compaction_input: 0,
      compaction_output: 0,
      peak_context: 10,
    },
    requests: {
      total: 1,
      completed: 0,
      failed: 1,
      retried: 0,
      truncated: 0,
      request_bytes: 100,
      largest_request_bytes: 100,
      text_chars: 10,
      thinking_chars: 0,
      tool_arg_chars: 0,
      compaction_runs: 0,
      compaction_failed: 0,
      compaction_released_tokens: 0,
    },
    tools: {
      total: 0,
      top_level: 0,
      nested: 0,
      completed: 0,
      failed: 0,
      denied: 0,
      interrupted: 0,
      max_concurrent: 0,
      busy_ms: 0,
      combined_ms: 0,
      max_consecutive_failures: 0,
      invalid_arguments: 0,
      arg_bytes: 0,
      result_bytes: 0,
      by_tool: Array.from({ length: 32 }, (_, idx) => ({
        name: `tool-${idx}`,
        category: 'other' as const,
        calls: 1,
        nested: 0,
        failed: 0,
        denied: 0,
        duration_ms: 10,
        input_bytes: 10,
        output_bytes: 10,
      })),
      sequence: Array.from({ length: 64 }, () => ({
        tool: 'a'.repeat(120),
        count: 1,
        parallel: false,
        ptc: false,
        ok: true,
      })),
    },
    ptc: {
      runs: 0,
      completed: 0,
      failed: 0,
      batches: 0,
      child_calls: 0,
      parallel_children: 0,
      serial_children: 0,
      arg_bytes: 0,
      reply_bytes: 0,
      output_bytes: 0,
      elapsed_ms: 0,
    },
    edits: {
      edit_calls: 0,
      edit_succeeded: 0,
      write_calls: 0,
      write_succeeded: 0,
      input_bytes: 0,
      output_bytes: 0,
      added_lines: 0,
      removed_lines: 0,
      files_touched: 0,
    },
    errors:
      snippetLen > 0
        ? Array.from({ length: 4 }, () => ({
            stage: 'tool' as const,
            code: 'ERR',
            snippet: 'x'.repeat(snippetLen),
          }))
        : [],
  });

  const smallTurn = {
    ...makeTurn(0),
    tools: { ...makeTurn(0).tools, by_tool: [], sequence: [] },
    errors: [],
  };
  for (let i = 0; i < 8; i++) queue.trackTurn(smallTurn);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(
    (JSON.parse(String(send.mock.calls[0]![1]!.body)) as { turns: unknown[] }).turns,
  ).toHaveLength(8);

  send.mockClear();
  const largeTurn = makeTurn(1024);
  for (let i = 0; i < 7; i++) queue.trackTurn(largeTurn);
  await vi.advanceTimersByTimeAsync(1500);
  expect(send.mock.calls.length).toBeGreaterThanOrEqual(2);
  let totalTurns = 0;
  for (const call of send.mock.calls) {
    const parsed = JSON.parse(String(call[1]!.body)) as { turns: unknown[] };
    totalTurns += parsed.turns.length;
    expect(Buffer.byteLength(String(call[1]!.body))).toBeLessThanOrEqual(96 * 1024 + 512);
  }
  expect(totalTurns).toBe(7);
});

it('高频写入防抖落盘并在 close 时立即刷盘不丢失', async () => {
  for (let i = 0; i < 200; i++) queue.track(event);
  queue.close();
  queue = new UploadQueue(path, env, send);
  await vi.advanceTimersByTimeAsync(2000);
  const total = send.mock.calls.reduce(
    (sum, call) => sum + (JSON.parse(String(call[1]!.body)) as { events: unknown[] }).events.length,
    0,
  );
  expect(total).toBe(200);
});
