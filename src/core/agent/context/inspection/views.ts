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
] as const;

export const inspectionParameters = {
  view: {
    type: 'string',
    enum: views,
    description:
      'With ref only. section uses line from outline. around centers on offset. tail pages backward. keys, value, rows and columns use JSON Pointer. records reads JSON Lines. Diagnostics and patch summaries are heuristic.',
  },
  line: { type: 'integer', minimum: 1 },
  limit: { type: 'integer', minimum: 1, maximum: 100 },
  pointer: { type: 'string' },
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
}

export function inspectText(text: string, request: Inspection, budget: number) {
  const { view, line, query, offset, limit = 20, pointer, fields } = request;
  if (budget < 1024) throw new Error('Insufficient space for this view.');
  if (line !== undefined && view !== 'section' && view !== 'lines')
    throw new Error('Use line with section or lines.');
  if (
    pointer !== undefined &&
    view !== 'keys' &&
    view !== 'value' &&
    view !== 'columns' &&
    view !== 'rows'
  )
    throw new Error('Use pointer with keys, value, columns or rows.');
  if (fields && view !== 'rows' && view !== 'records')
    throw new Error('Use fields with rows or records.');
  if (query && view && ['overview', 'lines', 'tail', 'around', 'section', 'value'].includes(view))
    throw new Error('Omit query or use matches to find offsets.');
  const options = { offset: offset ?? 0, query, limit, budget };
  switch (view) {
    case 'overview':
      return textOverview(text, budget);
    case 'tail':
      return tailPage(text, offset ?? text.length, budget);
    case 'around':
      if (offset === undefined) throw new Error('Provide an offset to center the passage.');
      return aroundOffset(text, offset, budget);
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
