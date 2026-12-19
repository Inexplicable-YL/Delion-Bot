import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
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

it('reassembles escaped subagent reports from bounded serialized pages with original byte coordinates', () => {
  const reply = ('\u0001\n"\\' + String.fromCodePoint(0x1f30d) + '\u6587').repeat(1700);
  let offset = 0;
  let reconstructed = '';
  while (offset < Buffer.byteLength(reply)) {
    const result = readTaskOutput(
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

it('commits only the source bytes delivered by bounded command pages, including speculative program reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'delion-task-page-'));
  const log = join(dir, 'command.log');
  try {
    const raw = ('\u0000\u0003' + String.fromCodePoint(0x1f30d) + '\r\n').repeat(1600);
    writeFileSync(log, raw);
    let cursor = 0;
    const read = (offset?: number) => {
      const result = readTaskOutput(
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
      const preview = program.run(() => read());
      expect(preview.nextOffset).toBeGreaterThan(0);
      expect(cursor).toBe(0);
    }
    let assembled = '';
    {
      using program = new ProgramTaskReads();
      const first = program.run(() => read());
      const second = program.run(() => read());
      expect(first.offset).toBe(0);
      expect(second.offset).toBe(first.nextOffset);
      assembled = first.output + second.output;
      program.commit();
      expect(cursor).toBe(second.nextOffset);
    }
    const committed = cursor;
    expect(read(0).offset).toBe(0);
    expect(cursor).toBe(committed);
    while (cursor < Buffer.byteLength(raw)) {
      const before = cursor;
      const page = read();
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
