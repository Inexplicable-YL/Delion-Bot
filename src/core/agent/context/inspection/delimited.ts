import { shortLabel } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

type Separator = ',' | '\t' | ';' | '|';

interface Row {
  values: string[];
  line: number;
  offset: number;
  index: number;
}

function* records(text: string, delimiter: Separator): Generator<Row> {
  let start = 0;
  let line = 1;
  let rowLine = 1;
  let quoted = false;
  let closed = false;
  let value = '';
  let part = 0;
  let values: string[] = [];
  let index = 0;
  for (let cursor = 0; cursor <= text.length; cursor++) {
    const c = text[cursor];
    if (quoted) {
      if (c === '\n') line++;
      if (c !== '"') continue;
      value += text.slice(part, cursor);
      if (text[cursor + 1] === '"') {
        cursor++;
        value += '"';
      } else {
        quoted = false;
        closed = true;
      }
      part = cursor + 1;
      continue;
    }
    if (c === '"' && cursor === part && !closed) {
      quoted = true;
      part = cursor + 1;
      continue;
    }
    if (c !== undefined && c !== delimiter && c !== '\r' && c !== '\n') {
      if (closed && c !== ' ' && c !== '\t')
        throw new Error(
          'Unexpected character after a quoted field at line ' + line + '. Check delimiter.',
        );
      continue;
    }
    if (!closed) value += text.slice(part, cursor);
    values.push(value);
    if (values.length > 4096)
      throw new Error('Too many fields in a single record. Check delimiter.');
    value = '';
    closed = false;
    if (c !== delimiter) {
      if (cursor !== start) {
        yield { values, line: rowLine, offset: start, index };
        index++;
      }
      if (c === '\r' && text[cursor + 1] === '\n') cursor++;
      line++;
      rowLine = line;
      start = cursor + 1;
      values = [];
    }
    part = cursor + 1;
  }
  if (quoted) throw new Error('Unclosed quoted field at line ' + rowLine + '.');
}

function guessDelimiter(text: string) {
  const counts = new Map<Separator, number>([
    [',', 0],
    ['\t', 0],
    [';', 0],
    ['|', 0],
  ]);
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '\r' || c === '\n') break;
    if (c === ',' || c === '\t' || c === ';' || c === '|') counts.set(c, counts.get(c)! + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1])[0]![0];
}

function columnNames(header: Row) {
  const used = new Set<string>();
  const suffixes = new Map<string, number>();
  return header.values.map((value, index) => {
    const base = value.trim() || 'column_' + (index + 1);
    let key = base;
    let suffix = suffixes.get(base) ?? 1;
    while (used.has(key)) key = base + '_' + ++suffix;
    used.add(key);
    suffixes.set(base, suffix);
    return key;
  });
}

function selection(names: string[], fields?: string[]) {
  if (!fields?.length) return names.map((_, index) => index);
  return [...new Set(fields)].map((field) => {
    const index = names.indexOf(field);
    if (index < 0) throw new Error('Unknown column. Use table to inspect column names.');
    return index;
  });
}

interface ColumnSummary {
  name: string;
  index: number;
  empty: number;
  absent: number;
  numeric: number;
  min?: number;
  max?: number;
  first?: string;
  longest: number;
}

function summarize(rows: Iterable<Row>, names: string[], selected: number[], options: PageOptions) {
  const columns: ColumnSummary[] = selected
    .toSorted((a, b) => a - b)
    .map((index) => ({
      name: names[index]!,
      index,
      empty: 0,
      absent: 0,
      numeric: 0,
      longest: 0,
    }));
  let count = 0;
  let irregular = 0;
  for (const row of rows) {
    count++;
    if (row.values.length !== names.length) irregular++;
    for (const column of columns) {
      const value = row.values[column.index];
      if (value === undefined) {
        column.absent++;
        continue;
      }
      if (!value.length) {
        column.empty++;
        continue;
      }
      column.first ??= shortLabel(value, 128);
      column.longest = Math.max(column.longest, value.length);
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) continue;
      const number = Number(value);
      if (!Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) continue;
      column.numeric++;
      column.min = Math.min(column.min ?? number, number);
      column.max = Math.max(column.max ?? number, number);
    }
  }
  function* summaryRows() {
    for (const column of columns) {
      if (!includesQuery(options.query, column.name)) continue;
      yield { position: column.index, value: { ...column, name: shortLabel(column.name, 160) } };
    }
  }
  return {
    records: count,
    columns: names.length,
    irregular,
    ...collectPage(summaryRows(), options),
  };
}

function dataRows(rows: Iterable<Row>, names: string[], selected: number[], options: PageOptions) {
  const width = Math.min(selected.length, 12);
  const shown = selected.slice(0, width);
  const columns = shown.map((index) => shortLabel(names[index]!, 80));
  const allowance = options.budget - Buffer.byteLength(JSON.stringify(columns)) - 96;
  if (allowance < 256) throw new Error('Select fewer fields.');
  const maxCell = Math.min(320, Math.floor((allowance - 160) / Math.max(width, 1)) - 4);
  if (maxCell < 16) throw new Error('Select fewer fields.');
  function* items() {
    for (const row of rows) {
      if (row.index - 1 < options.offset) continue;
      if (options.query && !row.values.some((value) => includesQuery(options.query, value)))
        continue;
      const values = shown.map((index) => {
        const value = row.values[index];
        if (value === undefined) return null;
        const label = shortLabel(value, maxCell);
        return label;
      });
      yield {
        position: row.index - 1,
        value: {
          row: row.index - 1,
          line: row.line,
          offset: row.offset,
          values,
          ...(values.some(
            (value, index) => value !== null && value !== row.values[shown[index]!],
          ) && { partial: true }),
          ...(row.values.length !== names.length && { width: row.values.length }),
        },
      };
    }
  }
  return {
    columns,
    ...(selected.length > width && { omittedColumns: selected.length - width }),
    ...collectPage(items(), { ...options, budget: allowance }),
  };
}

export function delimitedPage(
  text: string,
  view: 'table' | 'data',
  delimiter: Separator | undefined,
  fields: string[] | undefined,
  options: PageOptions,
) {
  const separator = delimiter ?? guessDelimiter(text);
  const rows = records(text, separator);
  const header = rows.next();
  if (header.done) throw new Error('Expected a delimited header row.');
  const names = columnNames(header.value);
  const selected = selection(names, fields);
  const page =
    view === 'table'
      ? summarize(rows, names, selected, options)
      : dataRows(rows, names, selected, options);
  return { delimiter: separator, ...page };
}
