import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as XLSX from 'xlsx';
import { Button } from '../../../../ui/Button';
import { DocumentZoomControls } from '../../../../ui/DocumentToolbar';
import { pinchZoomRef } from './use-pinch-zoom';
import { ErrorText } from '../../../../ui/Alert';
import { errorMessage } from '../../../../core/protocol/contract';

const SHEET_ROW_LIMIT = 2000;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.1;

interface SheetTab {
  name: string;
  table: string;
  truncated: boolean;
}

export function sanitizeTableHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc
    .querySelectorAll('script,iframe,object,embed,form,base,meta,link,style')
    .forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes))
      if (attr.name.startsWith('on') || attr.name === 'srcdoc') el.removeAttribute(attr.name);
  });
  doc.querySelectorAll('a[href]').forEach((a) => {
    try {
      if (!['https:', 'http:'].includes(new URL(a.getAttribute('href')!).protocol))
        a.removeAttribute('href');
    } catch {
      a.removeAttribute('href');
    }
  });
  return doc.body.innerHTML;
}

export function tableHtml(sheet: XLSX.WorkSheet): string {
  const html = XLSX.utils.sheet_to_html(sheet);
  const table = /<table[\s\S]*?<\/table>/.exec(html)?.[0] ?? '';
  return table ? sanitizeTableHtml(table) : '';
}

function sheetTruncated(sheet: XLSX.WorkSheet): boolean {
  const range = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
  return !!range && range.e.r + 1 >= SHEET_ROW_LIMIT;
}

export function SheetPreview({
  url,
  toolbar,
}: {
  url: string;
  toolbar: (controls: ReactNode) => ReactNode;
}) {
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(1);
  const workbook = useQuery({
    queryKey: ['preview', 'sheet', url],
    networkMode: 'always',
    queryFn: async ({ signal }): Promise<SheetTab[]> => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const book = XLSX.read(new Uint8Array(await response.arrayBuffer()), {
        type: 'array',
        cellHTML: false,
        sheetRows: SHEET_ROW_LIMIT,
      });
      return book.SheetNames.map((name) => {
        const sheet = book.Sheets[name]!;
        return { name, table: tableHtml(sheet), truncated: sheetTruncated(sheet) };
      });
    },
    gcTime: 0,
  });
  const sheets = workbook.data ?? [];
  const loaded = workbook.isSuccess;
  const error = workbook.isError && !workbook.isFetching ? errorMessage(workbook.error) : '';
  const step = (direction: number) =>
    setZoom((value) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value + direction * ZOOM_STEP)));
  const current = sheets[active];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {toolbar(
        <DocumentZoomControls
          zoom={zoom}
          zoomOutLabel={i18nT('document.reduce_table')}
          zoomInLabel={i18nT('document.enlarge_table')}
          onZoomOut={() => step(-1)}
          onZoomIn={() => step(1)}
          onReset={() => setZoom(1)}
        />,
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={pinchZoomRef(setZoom, MIN_ZOOM, MAX_ZOOM)}
          className="absolute inset-0 overflow-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
          style={{ paddingBlockEnd: 'var(--document-chat-inset, 0px)' }}
        >
          {loaded && !sheets.length && (
            <p className="p-6 text-ui-body text-ink-2">{i18nT('document.the_workbook_has_no')}</p>
          )}
          {current && (
            <div
              data-document-content=""
              data-document-sheet={current.name}
              style={{ zoom }}
              className="inline-block min-w-full p-4 text-ui-subhead"
            >
              {current.truncated && (
                <p role="status" className="mb-2 text-ink-2">
                  {i18nT('document.the_table_is_larger')}
                  {SHEET_ROW_LIMIT}
                  {i18nT('document.ok')}
                </p>
              )}
              <div
                className="[&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-inset [&_th]:px-2 [&_th]:py-1"
                dangerouslySetInnerHTML={{ __html: current.table }}
              />
            </div>
          )}
        </div>
        {error && (
          <ErrorText size="sm" className="absolute inset-x-0 top-0 bg-surface p-3">
            {i18nT('document.table_opening_failed')}
            {error}
            <button className="ml-2 underline" onClick={() => void workbook.refetch()}>
              {i18nT('document.retry')}
            </button>
          </ErrorText>
        )}
        {!loaded && !error && (
          <p role="status" className="absolute inset-x-0 top-0 p-3 text-ui-body text-ink-2">
            {i18nT('document.loading_form')}
          </p>
        )}
      </div>
      {sheets.length > 0 && (
        <div
          role="tablist"
          aria-label={i18nT('document.worksheet')}
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-t px-2 py-1"
        >
          {sheets.map((sheet, index) => (
            <Button
              key={sheet.name}
              size="sm"
              role="tab"
              aria-selected={index === active}
              variant={index === active ? 'secondary' : 'ghost'}
              onClick={() => setActive(index)}
            >
              {sheet.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
