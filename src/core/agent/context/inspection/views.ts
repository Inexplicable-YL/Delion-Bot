import { referencePage } from './links';
import { patternPage } from './patterns';
import { passagePage } from './passages';
import { notebookPage } from './notebook';
import { delimitedPage } from './delimited';
import { symbolPage, symbolBody } from './symbols';
import { sourceLanguage } from './source-lines';
import { importsPage } from './imports';
import { codeBlock, fencePage } from './fences';
import { markdownOutline, markdownSection } from '../markdown-navigation';
import { matchWindows, encodedSize } from '../text-navigation';
import { aroundOffset, linePage, tailPage } from './lines';
import { diagnosticsPage } from './diagnostics';
import { patchPage } from './diff';
import { jsonPage, recordsPage } from './json';
import { textOverview } from './overview';

const views = [
  'overview',
  'lines',
  'ranges',
  'passages',
  'patterns',
  'tail',
  'around',
  'matches',
  'outline',
  'section',
  'diagnostics',
  'files',
  'hunks',
  'keys',
  'value',
  'rows',
  'columns',
  'records',
  'table',
  'data',
  'cells',
  'cell',
  'outputs',
  'output',
  'symbols',
  'symbol',
  'imports',
  'links',
  'fences',
  'code',
] as const;

export const inspectionParameters = {
  view: {
    type: 'string',
    enum: views,
    description:
      'ranges uses query like 1-5,38,44-50. passages ranks by query. patterns summarizes recurring log lines. section, symbol and code use line from outline, symbols and fences. Use zero-based cell and output for notebooks. table and data treat the first CSV row as headers. around centers on offset. tail pages backward. keys, value, rows and columns use JSON Pointer. records reads JSON Lines. Diagnostics and patch summaries are heuristic.',
  },
  line: { type: 'integer', minimum: 1 },
  limit: { type: 'integer', minimum: 1, maximum: 100 },
  pointer: { type: 'string' },
  cell: { type: 'integer', minimum: 0 },
  output: { type: 'integer', minimum: 0 },
  delimiter: { type: 'string', enum: [',', '\t', ';', '|'] },
  fields: { type: 'array', items: { type: 'string' }, maxItems: 12 },
};

export interface Inspection {
  view?: (typeof views)[number];
  offset?: number;
  query?: string;
  line?: number;
  limit?: number;
  pointer?: string;
  fields?: string[];
  cell?: number;
  output?: number;
  delimiter?: ',' | '\t' | ';' | '|';
}

export function inspectText(text: string, request: Inspection, budget: number, path = '') {
  const { view, line, query, offset, limit = 20, pointer, fields } = request;
  if (budget < 1024) throw new Error('Insufficient space for this view.');
  if (
    line !== undefined &&
    view !== 'section' &&
    view !== 'lines' &&
    view !== 'symbol' &&
    view !== 'code'
  )
    throw new Error('Use line with section, symbol, code or lines.');
  if (
    pointer !== undefined &&
    view !== 'keys' &&
    view !== 'value' &&
    view !== 'columns' &&
    view !== 'rows'
  )
    throw new Error('Use pointer with keys, value, columns or rows.');
  if (fields && view !== 'rows' && view !== 'records' && view !== 'table' && view !== 'data')
    throw new Error('Use fields with rows, records, table or data.');
  if (
    query &&
    view &&
    [
      'overview',
      'lines',
      'tail',
      'around',
      'section',
      'value',
      'cell',
      'output',
      'symbol',
      'code',
    ].includes(view)
  )
    throw new Error('Omit query or use matches to find offsets.');
  const options = { offset: offset ?? 0, query, limit, budget };
  if (request.cell !== undefined && view !== 'cell' && view !== 'output' && view !== 'outputs')
    throw new Error('Choose cell, outputs or output.');
  if (request.output !== undefined && view !== 'output')
    throw new Error('Choose output to select one cell output.');
  if (request.delimiter !== undefined && view !== 'table' && view !== 'data')
    throw new Error('Use delimiter with table or data.');
  switch (view) {
    case 'cells':
    case 'cell':
    case 'outputs':
    case 'output':
      return notebookPage(text, view, request.cell, request.output, options);
    case 'table':
    case 'data':
      return delimitedPage(text, view, request.delimiter, fields, options);
    case 'symbols':
      return symbolPage(text, sourceLanguage(path), options);
    case 'symbol':
      if (!line) throw new Error('Use line from symbols.');
      return symbolBody(text, sourceLanguage(path), line, offset, budget);
    case 'imports':
      return importsPage(text, sourceLanguage(path), options);
    case 'links':
      return referencePage(text, options);
    case 'fences':
      return fencePage(text, options);
    case 'code':
      if (!line) throw new Error('Use line from fences.');
      return codeBlock(text, line, offset, budget);
    case 'overview':
      return textOverview(text, budget);
    case 'tail':
      return tailPage(text, offset ?? text.length, budget);
    case 'around':
      if (offset === undefined) throw new Error('Provide an offset to center the passage.');
      return aroundOffset(text, offset, budget);
    case 'patterns':
      return patternPage(text, options);
    case 'passages':
      return passagePage(text, options);
    case 'ranges':
      if (!query) throw new Error('Provide line ranges in query.');
      return linePage(text, options, undefined, query);
    case 'lines':
      return linePage(text, options, line);
    case 'matches':
      if (!query) throw new Error('Provide a literal query.');
      return matchWindows(text, query, offset ?? 0, limit, budget);
    case 'outline':
      return markdownOutline(text, offset ?? 0, limit, budget, query);
    case 'section':
      if (!line) throw new Error('Provide a heading line from outline.');
      return markdownSection(text, line, offset, budget);
    case 'diagnostics':
      return diagnosticsPage(text, options);
    case 'files':
    case 'hunks':
      return patchPage(text, view === 'hunks', options);
    case 'records':
      return recordsPage(text, options, fields);
    case 'keys':
    case 'value':
    case 'columns':
    case 'rows':
      return jsonPage(text, view, pointer ?? '', options, fields);
    default:
      throw new Error('Choose a view.');
  }
}

export function inspectionResult(text: string, request: Inspection, info: object, window: number) {
  const header = { ...info, view: request.view };
  const cap = Math.max(2048, Math.min(16384, Math.floor(window / 2)));
  const page = inspectText(text, request, cap - encodedSize(header) - 32);
  const result = JSON.stringify({ ...header, ...page });
  if (Buffer.byteLength(result) > cap)
    throw new Error('View exceeds the model budget. Select a smaller range.');
  return {
    content: [{ type: 'text' as const, text: result }],
    details: {
      indexPage: true,
      ...('nextOffset' in page && { truncated: true }),
    },
  };
}
