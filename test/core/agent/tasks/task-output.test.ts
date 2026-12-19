import {
  appendFileSync,
  mkdtempDisposableSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readTaskOutput } from '../../../../src/core/agent/tasks/task-output';
import { ProgramTaskReads } from '../../../../src/core/agent/tasks/program-reads';

const task = {
  taskId: 'report',
  kind: 'bash' as const,
  status: 'completed' as const,
  statusText: 'completed',
  startedAt: 11,
  finishedAt: 28,
  collected: false,
  notified: false,
};

it('reassembles escaped subagent reports from bounded serialized pages with original byte coordinates', async () => {
  const reply = ('\u0001\n"\\' + String.fromCodePoint(0x1f30d) + '\u6587').repeat(1700);
  let offset = 0;
  let reconstructed = '';
  while (offset < Buffer.byteLength(reply)) {
    const result = await readTaskOutput(
      { ...task, kind: 'subagent', reply },
      { offset, window: 2048, format: 'json' },
      () => {},
    );
    const text = result.content[0]!.text;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    const page = JSON.parse(text);
    expect(page.offset).toBe(offset);
    expect(page.nextOffset).toBeGreaterThan(offset);
    expect(page.nextOffset).toBe(offset + Buffer.byteLength(page.reply));
    reconstructed += page.reply;
    offset = page.nextOffset;
    expect(page.hasMore).toBe(offset < Buffer.byteLength(reply));
  }
  expect(reconstructed).toBe(reply);
});

it('commits only the source bytes delivered by bounded command pages, including speculative program reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'delion-task-page-'));
  const log = join(dir, 'command.log');
  try {
    const raw = ('\u0000\u0003' + String.fromCodePoint(0x1f30d) + '\r\n').repeat(1600);
    writeFileSync(log, raw);
    let cursor = 0;
    const read = async (offset?: number) => {
      const result = await readTaskOutput(
        { ...task, log, cursor },
        { offset, window: 2048, format: 'json' },
        (state) => {
          if (state.cursor !== undefined) cursor = state.cursor;
        },
      );
      const text = result.content[0]!.text;
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
      return JSON.parse(text);
    };
    {
      using program = new ProgramTaskReads();
      const preview = await program.run(() => read());
      expect(preview.nextOffset).toBeGreaterThan(0);
      expect(cursor).toBe(0);
    }
    let assembled = '';
    {
      using program = new ProgramTaskReads();
      const first = await program.run(() => read());
      const second = await program.run(() => read());
      expect(first.offset).toBe(0);
      expect(second.offset).toBe(first.nextOffset);
      assembled = first.output + second.output;
      program.commit();
      expect(cursor).toBe(second.nextOffset);
    }
    const committed = cursor;
    expect((await read(0)).offset).toBe(0);
    expect(cursor).toBe(committed);
    while (cursor < Buffer.byteLength(raw)) {
      const before = cursor;
      const page = await read();
      expect(cursor).toBeGreaterThan(before);
      expect(page.offset).toBe(before);
      assembled += page.output;
    }
    expect(assembled).toBe(raw);
  } finally {
    rmSync(log, { force: true });
    rmdirSync(dir);
  }
});

it('finds non-overlapping literal matches across reads and resumes an unfinished match after append', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'task-match-'));
  const log = join(dir.path, 'live.log');
  const query = '错误.*错误';
  const prefix = 'A'.repeat(256 * 1024 - 2);
  const first = query + '.*错误\n';
  const second = query + '\n';
  const pending = Buffer.from(query);
  writeFileSync(log, prefix + first + second);
  appendFileSync(log, pending.subarray(0, 2));
  const inspect = async (params: {
    query?: string;
    tail?: boolean;
    offset?: number;
    signal?: AbortSignal;
  }) => {
    const result = await readTaskOutput(
      { ...task, log, status: 'running', cursor: prefix.length + 4 },
      { format: 'json', limit: 32, ...params },
      () => {
        throw new Error('Inspection changed the cursor');
      },
    );
    return JSON.parse(result.content[0]!.text);
  };
  const a = await inspect({ query });
  expect(a).toMatchObject({
    matched: true,
    offset: prefix.length,
    nextMatchOffset: prefix.length + Buffer.byteLength(first),
  });
  const b = await inspect({ query, offset: a.nextMatchOffset });
  expect(b).toMatchObject({
    matched: true,
    output: second,
    resumeOffset: prefix.length + Buffer.byteLength(first + query),
  });
  expect(b.nextMatchOffset).toBeUndefined();
  const tail = await inspect({ tail: true });
  expect(tail.output.endsWith(second)).toBe(true);
  const miss = await inspect({ query, offset: b.resumeOffset });
  expect(miss).toMatchObject({ matched: false, output: '', resumeOffset: b.resumeOffset });
  appendFileSync(log, pending.subarray(2));
  expect(await inspect({ query, offset: miss.resumeOffset })).toMatchObject({
    matched: true,
    output: query,
    offset: prefix.length + Buffer.byteLength(first + second),
  });
  const controller = new AbortController();
  const cancelled = inspect({ query: 'absent', signal: controller.signal });
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
});

it('reconstructs a report from its end within escaped page budgets without collecting it', async () => {
  const reply = '\u0001\n"\\🌍文'.repeat(1700);
  let offset: number | undefined;
  let assembled = '';
  do {
    const result = await readTaskOutput(
      { ...task, kind: 'subagent', reply },
      { format: 'json', tail: true, offset, window: 2048 },
      () => {
        throw new Error('Inspection collected a report');
      },
    );
    const text = result.content[0]!.text;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
    const page = JSON.parse(text);
    expect(page.offset + Buffer.byteLength(page.reply)).toBe(offset ?? Buffer.byteLength(reply));
    expect(page.reply.length).toBeGreaterThan(0);
    expect(page.collected).toBe(false);
    expect(page.hasMore).toBe(page.offset > 0);
    assembled = page.reply + assembled;
    offset = page.previousOffset;
  } while (offset !== undefined);
  expect(assembled).toBe(reply);
});
