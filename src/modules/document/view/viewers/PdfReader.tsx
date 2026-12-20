import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, useState, type ReactNode } from 'react';
import { AnnotationMode, type PDFDocumentLoadingTask } from 'pdfjs-dist';
import { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import {
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
} from '@heroicons/react/24/outline';
import {
  DocumentToolbarButton,
  DocumentToolbarDivider,
  DocumentZoomControls,
} from '../../../../ui/DocumentToolbar';
import 'pdfjs-dist/web/pdf_viewer.css';
import { ErrorText } from '../../../../ui/Alert';
import { errorMessage } from '../../../../core/protocol/contract';
import { fitPageScale } from './page-fit';
import { wheelZoomFactor } from './use-pinch-zoom';
import { loadRangedPdf } from './pdf-source';

const MAX_PIXELS = 4 * 1024 * 1024;
const DRAWING_DELAY = 400;

export function PdfReader({
  url,
  initialScroll,
  onScroll,
  toolbar,
}: {
  url: string;
  initialScroll: () => number;
  onScroll?: (top: number) => void;
  toolbar: (controls: ReactNode) => ReactNode;
}) {
  const viewer = useRef<{
    instance: PDFViewer;
    fit: () => void;
    release: () => void;
  } | null>(null);
  const [position] = useState(() => {
    let top = initialScroll();
    return {
      read: () => top,
      write: (next: number) => {
        top = next;
      },
    };
  });
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [current, setCurrent] = useState(1);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const attachViewer = (pages: HTMLDivElement | null) => {
    if (!pages) return;
    let initialized = false;
    const element = pages.parentElement as HTMLDivElement;
    const controller = new AbortController();
    const lifecycle = new AbortController();
    const eventBus = new EventBus();
    const options = {
      container: element,
      viewer: pages,
      eventBus,
      removePageBorders: true,
      annotationMode: AnnotationMode.DISABLE,
      enableAutoLinking: false,
      maxCanvasPixels: MAX_PIXELS,
      enableDetailCanvas: false,
      abortSignal: lifecycle.signal,
    };
    const instance = new PDFViewer(options);
    let fitting = true;
    const fit = () => {
      const page = instance.getPageView(0);
      if (page)
        instance.currentScale = fitPageScale(element.clientWidth, page.viewport.width / page.scale);
    };
    viewer.current = {
      instance,
      fit: () => {
        fitting = true;
        fit();
      },
      release: () => {
        fitting = false;
      },
    };
    let task: PDFDocumentLoadingTask | undefined;
    const fail = (error: unknown) => {
      if (controller.signal.aborted) return;
      setError(errorMessage(error));
      initialized = false;
      setPageCount(0);
      controller.abort();
      instance.setDocument(null!);
      void task?.destroy();
    };
    const savePosition = () => {
      if (!initialized || controller.signal.aborted) return;
      const index = instance.currentPageNumber - 1;
      const page = instance.getPageView(index).div;
      if (!page.clientHeight) return;
      const top = Math.max(
        0,
        index +
          Math.max(0, Math.min(0.999, (element.scrollTop - page.offsetTop) / page.clientHeight)),
      );
      position.write(top);
      onScroll?.(top);
    };
    eventBus.on('pagesinit', () => {
      if (controller.signal.aborted) return;
      fit();
      const index = Math.min(instance.pagesCount - 1, Math.floor(position.read()));
      instance.currentPageNumber = index + 1;
      const page = instance.getPageView(index).div;
      element.scrollTop = page.offsetTop + (position.read() % 1) * page.clientHeight;
      initialized = true;
      setPageCount(instance.pagesCount);
      instance.update();
    });
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
      setCurrent(pageNumber);
    });
    eventBus.on('scalechanging', ({ scale }: { scale: number }) => setZoom(scale));
    eventBus.on('updateviewarea', savePosition);
    eventBus.on('pagerendered', ({ error }: { error?: unknown }) => {
      if (error) fail(error);
    });
    const resize = new ResizeObserver(() => {
      if (!initialized) return;
      if (fitting) fit();
      instance.update();
    });
    resize.observe(element);
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !initialized) return;
      event.preventDefault();
      fitting = false;
      instance.update();
      const bounds = element.getBoundingClientRect();
      instance.updateScale({
        scaleFactor: wheelZoomFactor(event),
        drawingDelay: DRAWING_DELAY,
        origin: [
          event.clientX - bounds.left + element.offsetLeft,
          event.clientY - bounds.top + element.offsetTop,
        ],
      });
    };
    element.addEventListener('wheel', wheel, { passive: false, signal: lifecycle.signal });
    void (async () => {
      task = (await loadRangedPdf(url, controller, fail, MAX_PIXELS * 4)) ?? undefined;
      if (!task) return;
      const doc = await task.promise;
      if (controller.signal.aborted) return;
      instance.setDocument(doc);
    })().catch(fail);
    return () => {
      resize.disconnect();
      lifecycle.abort();
      controller.abort();
      instance.setDocument(null!);
      viewer.current = null;
      void task?.destroy();
    };
  };
  const go = (page: number) => {
    if (viewer.current && Number.isFinite(page) && pageCount)
      viewer.current.instance.currentPageNumber = Math.min(
        pageCount,
        Math.max(1, Math.trunc(page)),
      );
  };
  const rescale = (change: (instance: PDFViewer) => void) => {
    if (!viewer.current) return;
    viewer.current.release();
    change(viewer.current.instance);
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {toolbar(
        <>
          <DocumentToolbarButton
            label={i18nT('document.previous_page')}
            disabled={!pageCount || current === 1}
            onClick={() => go(current - 1)}
          >
            <ChevronLeft />
          </DocumentToolbarButton>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              go(Number(pageDraft));
              e.currentTarget.querySelector('input')?.blur();
            }}
          >
            <label className="group flex h-6 min-w-14 cursor-text items-center justify-center gap-1 rounded-pill bg-surface px-2.5 tabular-nums shadow-hairline focus-within:shadow-focus">
              <input
                aria-label={i18nT('document.pdf_page_number')}
                className="min-w-2 bg-transparent text-center text-ink outline-none [field-sizing:content]"
                inputMode="numeric"
                value={pageDraft ?? String(current)}
                onChange={(e) => setPageDraft(e.target.value)}
                onFocus={(e) => {
                  setPageDraft(String(current));
                  e.currentTarget.select();
                }}
                onBlur={() => setPageDraft(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.blur();
                }}
              />
              <span aria-hidden className="text-ink group-focus-within:hidden">
                / {pageCount || '…'}
              </span>
            </label>
          </form>
          <DocumentToolbarButton
            label={i18nT('document.next_page')}
            disabled={!pageCount || current === pageCount}
            onClick={() => go(current + 1)}
          >
            <ChevronRight />
          </DocumentToolbarButton>
          <DocumentToolbarDivider />
          <DocumentZoomControls
            zoom={zoom}
            disabled={!pageCount}
            zoomOutLabel={i18nT('document.reduce_pdf')}
            zoomInLabel={i18nT('document.enlarge_pdf')}
            onZoomOut={() =>
              rescale((instance) => instance.decreaseScale({ drawingDelay: DRAWING_DELAY }))
            }
            onZoomIn={() =>
              rescale((instance) => instance.increaseScale({ drawingDelay: DRAWING_DELAY }))
            }
            onReset={() =>
              rescale((instance) => {
                instance.currentScaleValue = '1';
              })
            }
            onFit={() => viewer.current?.fit()}
          />
        </>,
      )}
      <div className="relative min-h-0 flex-1">
        <div
          className="absolute inset-0 overflow-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
          style={{ paddingBlockEnd: 'var(--document-chat-inset, 0px)' }}
        >
          <div
            key={`${url}:${attempt}`}
            ref={attachViewer}
            className="pdfViewer nisyro-pdf-pages"
            data-document-content=""
          />
        </div>
        {error && (
          <ErrorText size="sm" className="absolute inset-x-0 top-0 bg-surface p-3">
            {i18nT('document.pdf_opening_failed')}
            {error}
            <button
              className="ml-2 underline"
              onClick={() => {
                setPageCount(0);
                setError('');
                setAttempt((value) => value + 1);
              }}
            >
              {i18nT('document.retry')}
            </button>
          </ErrorText>
        )}
        {!pageCount && !error && (
          <p role="status" className="absolute inset-x-0 top-0 p-3 text-ui-body text-ink-2">
            {i18nT('document.loading_pdf')}
          </p>
        )}
      </div>
    </div>
  );
}
