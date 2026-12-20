import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import type { OfficeInstance } from 'office-lite';
import { DocumentZoomControls } from '../../../../ui/DocumentToolbar';
import { pinchZoomRef } from './use-pinch-zoom';
import { fitPageScale } from './page-fit';
import { cn } from '../../../../ui/cn';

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
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [pageWidth, setPageWidth] = useState<number | null>(null);
  const [fitZoom, setFitZoom] = useState(1);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const zoom = manualZoom ?? fitZoom;
  const changeZoom = (update: (value: number) => number) =>
    setManualZoom((value) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, update(value ?? fitZoom))));
  if (!url || (!readyUrl && failedUrl === url)) return children;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {toolbar(
        <DocumentZoomControls
          zoom={zoom}
          zoomOutLabel={i18nT('document.reduce_document')}
          zoomInLabel={i18nT('document.enlarge_document')}
          onZoomOut={() => changeZoom((value) => value - ZOOM_STEP)}
          onZoomIn={() => changeZoom((value) => value + ZOOM_STEP)}
          onReset={() => setManualZoom(1)}
          onFit={pageWidth ? () => setManualZoom(null) : undefined}
        />,
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={pinchZoomRef(changeZoom, MIN_ZOOM, MAX_ZOOM)}
          data-document-content=""
          className="absolute inset-0 overflow-auto overscroll-contain [overflow-anchor:none] [scrollbar-gutter:stable]"
          style={{ paddingBlockEnd: 'var(--document-chat-inset, 0px)' }}
        >
          {[...new Set([readyUrl, url])]
            .filter((version) => version !== null)
            .map((version) => (
              <OfficeVersion
                key={version}
                url={version}
                visible={version === readyUrl}
                zoom={zoom}
                pageWidth={pageWidth}
                onReady={(width) => {
                  setPageWidth(width || null);
                  setReadyUrl(version);
                }}
                onFitZoom={setFitZoom}
                onFailed={() => setFailedUrl(version)}
              />
            ))}
        </div>
        {!readyUrl && (
          <p role="status" className="absolute inset-x-0 top-0 p-3 text-ui-body text-ink-2">
            {i18nT('document.loading_documents')}
          </p>
        )}
      </div>
    </div>
  );
}

function OfficeVersion({
  url,
  visible,
  zoom,
  pageWidth,
  onReady,
  onFitZoom,
  onFailed,
}: {
  url: string;
  visible: boolean;
  zoom: number;
  pageWidth: number | null;
  onReady: (width: number) => void;
  onFitZoom: (zoom: number) => void;
  onFailed: () => void;
}) {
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
          const fit = () => onFitZoom(fitPageScale(scroller.clientWidth, width));
          fit();
          const resize = new ResizeObserver(fit);
          resize.observe(scroller);
          controller.signal.addEventListener('abort', () => resize.disconnect());
        }
        onReady(width);
      } catch {
        if (!controller.signal.aborted) onFailed();
      }
    })();
    return () => {
      controller.abort();
      instance?.destroy();
    };
  });

  return (
    <div
      ref={mountDocument}
      aria-hidden={!visible}
      style={{ zoom, width: pageWidth ?? undefined }}
      className={cn(
        'mx-auto min-h-full',
        !visible && 'invisible absolute inset-x-0 top-0 pointer-events-none',
      )}
    />
  );
}
