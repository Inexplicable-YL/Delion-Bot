import { expect, it } from 'vitest';
import {
  inspectFile,
  type FileInspection,
} from '../../../../src/core/agent/sandbox/file-inspection';

const inspect = (path: string, text: string, request: FileInspection) => {
  const result = inspectFile(path, Buffer.from(text), request, 4096);
  const body = result.content[0]!.text;
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2048);
  return JSON.parse(body);
};

it('navigates code around comments, nested declarations and literal braces', () => {
  const source = [
    'import {',
    ' Thing,',
    '} from "./thing";',
    '/*',
    'function ignored() {}',
    '*/',
    'export class Service {',
    '  run() {',
    '    return "}";',
    '  }',
    '}',
    'const next=1;',
  ].join('\n');
  const lookup = (request: FileInspection) => inspect('x.ts', source, request);
  expect(lookup({ view: 'imports' }).rows).toMatchObject([{ path: './thing', line: 1 }]);
  const symbols = lookup({ view: 'symbols' });
  expect(symbols.rows).toMatchObject([
    { name: 'Service' },
    { name: 'run', parent: 7 },
    { name: 'next' },
  ]);
  expect(lookup({ view: 'symbol', line: 8 }).text).toBe('  run() {\n    return "}";\n  }\n');
  const page = lookup({ view: 'lines', limit: 2 });
  expect(() =>
    inspect('x.ts', source + '!', {
      view: 'lines',
      offset: page.nextOffset,
      revision: page.revision,
    }),
  ).toThrow();
});

it('profiles CSV and pages through multiline quoted fields without changing row indices', () => {
  const csv = 'id,value,value\r\n1,"a,\r\nb",9\r\n2,"""quote""",10\r\n3,missing';
  const lookup = (request: FileInspection) => inspect('x.csv', csv, request);
  expect(lookup({ view: 'table', fields: ['value_2'] })).toMatchObject({
    records: 3,
    irregular: 1,
    rows: [{ min: 9, max: 10, absent: 1 }],
  });
  const first = lookup({ view: 'data', limit: 1, fields: ['value'] });
  expect(first.rows).toMatchObject([{ values: ['a,\r\nb'] }]);
  expect(lookup({ view: 'data', fields: ['value'], offset: first.nextOffset }).rows).toMatchObject([
    { line: 4, values: ['"quote"'] },
    { line: 5, values: ['missing'] },
  ]);
});

it('reads notebook source and error traces independently of binary outputs', () => {
  const doc = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        source: ['plot()\n', 'fail()'],
        outputs: [
          { output_type: 'display_data', data: { 'image/png': 'a'.repeat(50000) } },
          { output_type: 'error', ename: 'Error', traceback: ['\u001b[31mtrace\u001b[0m'] },
        ],
      },
    ],
  });
  const lookup = (request: FileInspection) => inspect('a.ipynb', doc, request);
  expect(lookup({ view: 'cells' }).rows).toMatchObject([{ firstError: 1, mediaOmitted: 1 }]);
  expect(lookup({ view: 'cell', cell: 0 }).text).toEqual('plot()\nfail()');
  expect(lookup({ view: 'output', cell: 0, output: 1 }).text).toEqual('Error\ntrace');
});
