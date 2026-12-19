import { expect, it } from 'vitest';
import { recallOutputTool, resultRef } from '../../../../src/core/agent/context/result-history';
import { shortenedResult } from '../../../../src/core/agent/context/result-budget';
import { inspectText } from '../../../../src/core/agent/context/inspection/views';

function saved(body: string) {
  const message = {
    role: 'toolResult' as const,
    toolCallId: 'test',
    timestamp: 1,
    toolName: 'command',
    isError: true,
    content: [{ type: 'text' as const, text: body }],
  };
  const tool = recallOutputTool();
  const context = {
    model: { contextWindow: 4096 },
    sessionManager: { getBranch: () => [{ type: 'message', message }] },
  };
  return {
    message,
    async read(request: object) {
      const result = await tool.execute(
        'read',
        { ref: resultRef(message), ...request },
        undefined,
        undefined,
        context as never,
      );
      const block = result.content[0];
      if (block?.type !== 'text') throw Error();
      expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(2048);
      return JSON.parse(block.text);
    },
  };
}

it('reconstructs an escaped log forward by lines and backward from its end', async () => {
  const source = 'intro\r\n' + '\\😀"\n'.repeat(410) + '\u0001'.repeat(1800) + 'end';
  const { read } = saved(source);
  for (const view of ['lines', 'tail']) {
    let result = '';
    let offset;
    do {
      const page = await read({ view, offset });
      result =
        view === 'tail'
          ? page.text + result
          : result + page.rows.map((r: { text: string }) => r.text).join('');
      offset = page.nextOffset;
    } while (offset !== undefined);
    expect(result).toBe(source);
  }
});

it('keeps a middle diagnostic available in a shortened result and at its original offset', async () => {
  const text =
    'ok\n'.repeat(1000) + 'src/main.ts(3,9): error TS2345: wrong type\n' + 'ok\n'.repeat(1000);
  const { read, message } = saved(text);
  expect(shortenedResult(message, 768).content[0]).toMatchObject({
    text: expect.stringContaining('TS2345'),
  });
  const page = await read({ view: 'diagnostics' });
  expect(page.rows).toMatchObject([
    { line: 1001, location: { path: 'src/main.ts', line: 3, column: 9 }, code: 'TS2345' },
  ]);
  expect((await read({ view: 'around', offset: page.rows[0].offset })).text).toContain('TS2345');
});

it('retrieves selected JSON columns, array rows and escaped keys without inherited properties', async () => {
  const { read } = saved(
    JSON.stringify({ 'a/b': [{ value: '42', large: 'a'.repeat(10000) }, { value: '43' }] }),
  );
  const pointer = '/a~1b';
  expect((await read({ view: 'columns', pointer })).rows).toMatchObject([
    { name: 'value', present: 2 },
    { name: 'large', missing: 1 },
  ]);
  const page = await read({ view: 'rows', pointer, fields: ['value'], limit: 1 });
  expect(page.rows).toMatchObject([{ fields: [{ key: 'value', preview: '42' }] }]);
  expect(
    await read({ view: 'value', pointer: pointer + '/' + page.nextOffset + '/value' }),
  ).toMatchObject({ text: '43' });
  await expect(read({ view: 'value', pointer: '/constructor' })).rejects.toThrow();
});

it('tracks file and hunk offsets in multi-file unified diffs', () => {
  const text =
    '--- a/file\n+++ b/file\n@@ -2,2 +2,2 @@ fn\n context\n-removed\n+added\n--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+added';
  expect(inspectText(text, { view: 'files' }, 2048)).toMatchObject({
    rows: [
      { file: 'file', added: 1, removed: 1 },
      { file: 'new', added: 1, status: 'added' },
    ],
  });
  expect(inspectText(text, { view: 'hunks', query: 'fn' }, 2048)).toMatchObject({
    rows: [{ offset: text.indexOf('@@'), originalLine: 2 }],
  });
});
