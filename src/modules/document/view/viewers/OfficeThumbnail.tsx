import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import type { OfficeInstance } from 'office-lite';

const IDLE_TIMEOUT_MS = 2000;

export function OfficeThumbnail({ url, fallback }: { url: string; fallback: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mount] = useState(() => (viewport: HTMLDivElement | null) => {
    if (!viewport) return;
    const controller = new AbortController();
    const stage = document.createElement('div');
    stage.className = 'absolute top-0 left-0 origin-top-left invisible';
    viewport.append(stage);
    let instance: OfficeInstance | undefined;
    let resize: ResizeObserver | undefined;
    const idle = requestIdleCallback(
      () => {
        void (async () => {
          try {
            const { renderOffice } = await import('office-lite');
            if (controller.signal.aborted) return;
            instance = await renderOffice(stage, url, {
              signal: controller.signal,
              pages: { from: 1, to: 1 },
              layout: 'print',
              sheet: 0,
            });
            if (controller.signal.aborted) {
              instance.destroy();
              return;
            }
            stage.querySelectorAll<HTMLElement>('.xl-tabs, .xl-page-picker').forEach((control) => {
              control.style.display = 'none';
            });
            const sheetScroll = stage.querySelector<HTMLElement>('.xl-scroll');
            if (sheetScroll) {
              sheetScroll.style.maxHeight = 'none';
              sheetScroll.style.overflow = 'visible';
              sheetScroll.style.border = '0';
            }
            const page = stage.querySelector<HTMLElement>('.dl-page, .pl-slide, .xl-paper');
            const width = page ? parseFloat(page.style.width) || page.offsetWidth : 0;
            const height = page ? parseFloat(page.style.height) || page.offsetHeight : 0;
            if (!page || !width || !height)
              throw new Error(i18nT('document.document_has_no_previewable'));
            const frame = page.closest<HTMLElement>('.pl-slide-box') ?? page;
            frame.style.margin = '0';
            stage.style.width = `${width}px`;
            stage.style.height = `${height}px`;
            stage.style.overflow = 'hidden';
            const fit = () => {
              const scale = viewport.clientWidth / width;
              stage.style.transform = `scale(${scale})`;
              stage.style.top = `${Math.max(0, (viewport.clientHeight - height * scale) / 2)}px`;
            };
            fit();
            resize = new ResizeObserver(fit);
            resize.observe(viewport);
            stage.classList.remove('invisible');
            setReady(true);
          } catch {
            if (!controller.signal.aborted) setFailed(true);
          }
        })();
      },
      { timeout: IDLE_TIMEOUT_MS },
    );
    return () => {
      controller.abort();
      cancelIdleCallback(idle);
      resize?.disconnect();
      instance?.destroy();
      stage.remove();
    };
  });
  if (failed) return fallback;
  return (
    <div ref={mount} className="relative size-full overflow-hidden" inert>
      {!ready && fallback}
    </div>
  );
}
