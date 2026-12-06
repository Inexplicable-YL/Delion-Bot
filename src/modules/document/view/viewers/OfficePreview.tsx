import { useState, type ReactNode } from 'react';
import type { OfficeInstance } from 'office-lite';
import { DocumentZoomControls } from '../../../../ui/DocumentToolbar';
import { pinchZoomRef } from './use-pinch-zoom';
import { fitPageScale } from './page-fit';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.1;

export function OfficePreview({
  url,
  toolbar,
  children,
}: {
  url: string;
  toolbar: (controls?: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [pageWidth, setPageWidth] = useState<number | null>(null);
  const [fitZoom, setFitZoom] = useState(1);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const zoom = manualZoom ?? fitZoom;
  const changeZoom = (update: (value: number) => number) =>
    setManualZoom((value) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, update(value ?? fitZoom))));
  const [mountDocument] = useState(() => (container: HTMLDivElement | null) => {
    if (!container) return;
    const controller = new AbortController();
    let instance: OfficeInstance | undefined;
    void (async () => {
      try {
        const { renderOffice } = await import('office-lite');
        if (controller.signal.aborted) return;
        instance = await renderOffice(container, url, { signal: controller.signal });
        if (controller.signal.aborted) {
          instance.destroy();
          return;
        }
        const page = container.querySelector<HTMLElement>('.pl-slide, .dl-page');
        const scroller = container.parentElement;
        const width = page ? parseFloat(page.style.width) : 0;
        if (scroller && width > 0) {
          setPageWidth(width);
          const fit = () => setFitZoom(fitPageScale(scroller.clientWidth, width));
          fit();
          const resize = new ResizeObserver(fit);
          resize.observe(scroller);
          controller.signal.addEventListener('abort', () => resize.disconnect());
        }
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('failed');
      }
    })();
    return () => {
      controller.abort();
      instance?.destroy();
    };
  });

  if (!url || status === 'failed') return children;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {toolbar(
        <DocumentZoomControls
          zoom={zoom}
          zoomOutLabel="缩小文档"
          zoomInLabel="放大文档"
          onZoomOut={() => changeZoom((value) => value - ZOOM_STEP)}
          onZoomIn={() => changeZoom((value) => value + ZOOM_STEP)}
          onReset={() => setManualZoom(1)}
          onFit={pageWidth ? () => setManualZoom(null) : undefined}
        />,
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={pinchZoomRef(changeZoom, MIN_ZOOM, MAX_ZOOM)}
          className="absolute inset-0 overflow-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
          style={{ paddingBlockEnd: 'var(--document-chat-inset, 0px)' }}
        >
          <div
            ref={mountDocument}
            style={{ zoom, width: pageWidth ?? undefined }}
            className="mx-auto min-h-full"
          />
        </div>
        {status === 'loading' && (
          <p role="status" className="absolute inset-x-0 top-0 p-3 text-ui-body text-ink-2">
            正在加载文档…
          </p>
        )}
      </div>
    </div>
  );
}
