import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatByName } from '../../../../core/protocol/files';
import { cn } from '../../../../ui/cn';
import type { ThumbnailKind } from '../render/thumbnail-render';
import { OfficeThumbnail } from './OfficeThumbnail';

const LAYOUT_WIDTH = 400;
const IDLE_TIMEOUT_MS = 2000;
const ZIP_THUMBNAIL_MAX_BYTES = 20 * 1024 * 1024;

function thumbnailKind(
  name: string,
  size: number,
): ThumbnailKind | 'docx' | 'pptx' | 'xlsx' | null {
  const format = formatByName(name);
  if (format === 'pdf' || format === 'markdown') return format;
  if (format === 'docx' || format === 'pptx' || format === 'xlsx')
    return size <= ZIP_THUMBNAIL_MAX_BYTES ? format : null;
  return format === null || format === 'text' ? 'text' : null;
}

const whenIdle = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const handle = requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
    signal.addEventListener(
      'abort',
      () => {
        cancelIdleCallback(handle);
        reject(signal.reason);
      },
      { once: true },
    );
  });

const fitPage = (page: HTMLDivElement | null) => {
  const viewport = page?.parentElement;
  if (!page || !viewport) return;
  const fit = () => {
    const scale = viewport.clientWidth / LAYOUT_WIDTH;
    page.style.transform = `scale(${scale})`;
    page.style.top = `${Math.max(0, (viewport.clientHeight - page.offsetHeight * scale) / 2)}px`;
  };
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(viewport);
  resize.observe(page);
  return () => resize.disconnect();
};

export function FileThumbnail({
  url,
  name,
  size,
  fallback,
}: {
  url: string;
  name: string;
  size: number;
  fallback: ReactNode;
}) {
  const kind = thumbnailKind(name, size);
  const office = kind === 'docx' || kind === 'pptx' || kind === 'xlsx';
  const staticKind = office ? null : kind;
  const [visible, setVisible] = useState(false);
  const { data } = useQuery({
    queryKey: ['preview', 'thumbnail', url],
    enabled: visible && staticKind !== null,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      await whenIdle(signal);
      const { renderThumbnail } = await import('../render/thumbnail-render');
      return renderThumbnail(url, staticKind!, signal);
    },
  });
  const observe = (element: HTMLDivElement | null) => {
    if (!element || visible || kind === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  };
  if (office && visible) return <OfficeThumbnail key={url} url={url} fallback={fallback} />;
  if (!data)
    return (
      <div className="size-full" ref={observe}>
        {fallback}
      </div>
    );
  return (
    <div
      className={cn(
        'relative flex size-full flex-col overflow-hidden text-ink',
        kind === 'pdf' && 'bg-paper',
      )}
      inert
    >
      {data.type === 'image' ? (
        <img alt="" className="my-auto h-auto w-full shrink-0" draggable={false} src={data.src} />
      ) : (
        <div
          className="pointer-events-none absolute top-0 left-0 origin-top-left"
          ref={fitPage}
          style={{ width: LAYOUT_WIDTH }}
        >
          {data.type === 'text' ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-ui-body">
              {data.text}
            </pre>
          ) : (
            <div
              className="text-ui-subhead [&_.markdown-preview]:p-0 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-inset [&_th]:px-2 [&_th]:py-1"
              dangerouslySetInnerHTML={{ __html: data.html }}
            />
          )}
        </div>
      )}
    </div>
  );
}
