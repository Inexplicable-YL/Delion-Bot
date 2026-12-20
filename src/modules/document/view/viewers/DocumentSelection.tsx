import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, useState, type ReactNode } from 'react';
import { showToast } from '../../../../ui/Toast';
import { errorMessage } from '../../../../core/protocol/contract';
import type { QuoteDocumentSelection } from '../tab/DocumentHost';
import { SelectionToolbar } from '../edit/SelectionToolbar';
import { documentClient } from '../client';
import { captureDocumentRegion, type DocumentRegion as Rect } from './capture-document-region';

const resizeHandles = [
  {
    edge: 'nw',
    label: 'document.upper_left_corner',
    position: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize',
  },
  {
    edge: 'n',
    label: 'document.above',
    position: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize',
  },
  {
    edge: 'ne',
    label: 'document.upper_right_corner',
    position: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize',
  },
  {
    edge: 'e',
    label: 'document.right',
    position: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
  },
  {
    edge: 'se',
    label: 'document.lower_right_corner',
    position: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize',
  },
  {
    edge: 's',
    label: 'document.below',
    position: 'left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-ns-resize',
  },
  {
    edge: 'sw',
    label: 'document.lower_left_corner',
    position: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize',
  },
  {
    edge: 'w',
    label: 'document.left',
    position: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize',
  },
];

const pageSelector =
  '.page[data-page-number], .pl-slide, .dl-page, .docx, [data-document-sheet], .xl-paper, .xl-grid';

export function documentRegionLocation(root: HTMLElement, region: Rect): string {
  const pages = Array.from(root.querySelectorAll<HTMLElement>(pageSelector)).filter(
    (page) =>
      !page.closest('[aria-hidden="true"]') &&
      !(page.matches('.xl-grid') && page.closest('.xl-paper')),
  );
  const locations = pages.flatMap((page, index) => {
    const bounds = page.getBoundingClientRect();
    const left = Math.max(region.x, bounds.left);
    const top = Math.max(region.y, bounds.top);
    const right = Math.min(region.x + region.width, bounds.right);
    const bottom = Math.min(region.y + region.height, bounds.bottom);
    if (right <= left || bottom <= top) return [];
    const sheet =
      page.dataset.documentSheet ??
      page.closest('.xl-root')?.querySelector('.xl-tab.on')?.textContent;
    const label = sheet
      ? i18nT('document.worksheet_2', {
          value0: sheet,
          value1: page.matches('.xl-paper') ? i18nT('document.page_2', { value0: index + 1 }) : '',
        })
      : page.matches('.pl-slide')
        ? i18nT('document.slides', { value0: index + 1 })
        : i18nT('document.page', { value0: page.dataset.pageNumber ?? index + 1 });
    const percent = (value: number, size: number) => Math.round((value / size) * 100);
    return [
      i18nT('document.area_relative_to_the', {
        value0: label,
        value1: percent(left - bounds.left, bounds.width),
        value2: percent(top - bounds.top, bounds.height),
        value3: percent(right - bounds.left, bounds.width),
        value4: percent(bottom - bounds.top, bounds.height),
      }),
    ];
  });
  return locations.join('\n');
}

export function documentHasTextAtPoint(target: Element, x: number, y: number): boolean {
  const style = getComputedStyle(target);
  if (style.userSelect === 'none') return false;
  if (style.cursor === 'text') return true;
  const doc = target.ownerDocument as Document & {
    caretRangeFromPoint(x: number, y: number): Range | null;
  };
  const caret = doc.caretRangeFromPoint(x, y);
  if (!caret || caret.startContainer.nodeType !== Node.TEXT_NODE) return false;
  const text = caret.startContainer;
  if (getComputedStyle(text.parentElement!).userSelect === 'none') return false;
  for (const offset of [caret.startOffset - 1, caret.startOffset]) {
    if (offset < 0 || offset >= (text.textContent?.length ?? 0)) continue;
    const character = doc.createRange();
    character.setStart(text, offset);
    character.setEnd(text, offset + 1);
    if (
      Array.from(character.getClientRects()).some(
        (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
      )
    )
      return true;
  }
  return false;
}

export function DocumentSelection({
  title,
  path,
  onQuote,
  bottomInset = 0,
  readOnlySource = false,
  children,
}: {
  title: string;
  path: string;
  onQuote: QuoteDocumentSelection;
  bottomInset?: number;
  readOnlySource?: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const selectedPage = useRef<HTMLElement>(null);
  const [drag, setDrag] = useState<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    limit: { left: number; top: number; right: number; bottom: number };
    rect: Rect;
    location: string;
    resize?: { edge: string; rect: Rect };
  } | null>(null);
  const [selection, setSelection] = useState<{
    text: string;
    rect: DOMRect;
    location: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const quote = (text: string, location: string) => ({
    preview: text,
    quote: i18nT('document.document_file', {
      value0: title,
      value1: path,
      value2: location,
      value3: readOnlySource ? i18nT('document.this_is_an_upload') : '',
      value4: text,
    }).slice(0, 20000),
    comment: '',
  });
  const cancel = () => {
    selectedPage.current = null;
    setDrag(null);
    setSelection(null);
  };
  const capture = async () => {
    if (!drag || !selectedPage.current || busy) return;
    setBusy(true);
    try {
      const bytes = await captureDocumentRegion(selectedPage.current, drag.rect);
      const image = await documentClient.stageRegionImage(bytes);
      onQuote(quote(i18nT('document.please_propose_modifications_based'), drag.location), image);
      cancel();
    } catch (error) {
      showToast({
        variant: 'error',
        title: i18nT('document.failed_to_add_document'),
        description: errorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  };
  const readSelection = () => {
    if (drag?.active) return;
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount) {
      setSelection(null);
      return;
    }
    const range = selected.getRangeAt(0);
    const parent =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement;
    if (!parent?.closest('[data-document-content]') || !root.current?.contains(parent)) {
      setSelection(null);
      return;
    }
    const text = selected.toString().trim();
    if (!text) return;
    const rect = range.getBoundingClientRect();
    setSelection({ text, rect, location: documentRegionLocation(root.current, rect) });
  };
  const region = drag && !drag.active && drag.rect.width > 0 && drag.rect.height > 0 ? drag : null;
  return (
    <div
      ref={(element) => {
        root.current = element;
        if (!element) return;
        document.addEventListener('selectionchange', readSelection);
        return () => document.removeEventListener('selectionchange', readSelection);
      }}
      tabIndex={-1}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape' && drag) {
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }
      }}
      onMouseUp={readSelection}
      onScrollCapture={cancel}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.pointerType === 'touch' || busy) return;
        const host = root.current;
        const target = event.target as Element;
        if (
          !host ||
          !target.closest('[data-document-content]') ||
          target.closest('button, a, input, textarea, select, [role="button"]')
        )
          return;
        cancel();
        if (documentHasTextAtPoint(target, event.clientX, event.clientY)) return;
        const page = Array.from(host.querySelectorAll<HTMLElement>(pageSelector)).find(
          (element) => {
            if (element.closest('[aria-hidden="true"]')) return false;
            const bounds = element.getBoundingClientRect();
            return (
              event.clientX >= bounds.left &&
              event.clientX <= bounds.right &&
              event.clientY >= bounds.top &&
              event.clientY <= bounds.bottom
            );
          },
        );
        if (!page) return;
        selectedPage.current = page;
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
        const bounds = host.getBoundingClientRect();
        const paper = page.getBoundingClientRect();
        setDrag({
          active: true,
          startX: event.clientX,
          startY: event.clientY,
          originX: bounds.left,
          originY: bounds.top,
          limit: {
            left: Math.max(bounds.left, paper.left),
            top: Math.max(bounds.top, paper.top),
            right: Math.min(bounds.right, paper.right),
            bottom: Math.min(bounds.bottom - bottomInset, paper.bottom),
          },
          rect: { x: event.clientX, y: event.clientY, width: 0, height: 0 },
          location: '',
        });
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus({ preventScroll: true });
      }}
      onPointerMove={(event) => {
        if (!drag?.active || !root.current) return;
        const x = Math.max(drag.limit.left, Math.min(drag.limit.right, event.clientX));
        const y = Math.max(drag.limit.top, Math.min(drag.limit.bottom, event.clientY));
        let rect = {
          x: Math.min(x, drag.startX),
          y: Math.min(y, drag.startY),
          width: Math.abs(x - drag.startX),
          height: Math.abs(y - drag.startY),
        };
        if (drag.resize) {
          const { edge, rect: original } = drag.resize;
          const left = edge.includes('w')
            ? Math.min(x, original.x + original.width - 1)
            : original.x;
          const right = edge.includes('e')
            ? Math.max(x, original.x + 1)
            : original.x + original.width;
          const top = edge.includes('n')
            ? Math.min(y, original.y + original.height - 1)
            : original.y;
          const bottom = edge.includes('s')
            ? Math.max(y, original.y + 1)
            : original.y + original.height;
          rect = { x: left, y: top, width: right - left, height: bottom - top };
        }
        setDrag({ ...drag, rect, location: documentRegionLocation(root.current, rect) });
      }}
      onPointerUp={(event) => {
        if (!drag?.active) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        setDrag({ ...drag, active: false, resize: undefined });
      }}
      onPointerCancel={cancel}
    >
      {children}
      {selection && !drag && (
        <SelectionToolbar
          visible
          anchor={{ current: { getBoundingClientRect: () => selection.rect } }}
          onRequestChange={() => {
            onQuote(quote(selection.text, selection.location));
            window.getSelection()?.removeAllRanges();
            setSelection(null);
          }}
        />
      )}
      {region && !busy && (
        <SelectionToolbar
          visible
          anchor={{ current: { getBoundingClientRect: () => DOMRect.fromRect(region.rect) } }}
          onRequestChange={() => void capture()}
        />
      )}
      {drag && (
        <div
          className="pointer-events-none absolute z-raised border border-ink-2"
          style={{
            left: drag.rect.x - drag.originX,
            top: drag.rect.y - drag.originY,
            width: drag.rect.width,
            height: drag.rect.height,
          }}
        >
          {drag.rect.width > 0 &&
            drag.rect.height > 0 &&
            (!drag.active || drag.resize) &&
            resizeHandles.map(({ edge, label, position }) => (
              <button
                aria-label={i18nT('document.adjust_marquee', { value0: i18nT(label) })}
                key={edge}
                type="button"
                disabled={busy}
                className={`pointer-events-auto absolute grid size-7 touch-none place-items-center focus-visible:outline focus-visible:outline-ink ${position}`}
                onPointerDown={(event) => {
                  if (event.button !== 0 || busy || !root.current) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setDrag({ ...drag, active: true, resize: { edge, rect: drag.rect } });
                  root.current.setPointerCapture(event.pointerId);
                }}
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full border border-ink-2 bg-surface"
                />
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
