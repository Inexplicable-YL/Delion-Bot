import { t as i18nT } from '../../../../core/protocol/i18n';
import { isTextContent, SNIFF_BYTES } from '../../../../core/protocol/files';
import { renderMarkdownPreview } from './markdown-preview';
import { loadRangedPdf } from '../viewers/pdf-source';
import './markdown-preview.css';

export type ThumbnailKind = 'pdf' | 'markdown' | 'text';
export type Thumbnail =
  { type: 'image'; src: string } | { type: 'html'; html: string } | { type: 'text'; text: string };

const PDF_PIXEL_WIDTH = 320;
const PDF_CANVAS_MAX_BYTES = 4 * 1024 * 1024;
const TEXT_HEAD_CHARS = 3000;

async function fetchBytes(url: string, signal: AbortSignal, range?: number) {
  const response = await fetch(url, {
    signal,
    ...(range ? { headers: { Range: `bytes=0-${range - 1}` } } : {}),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return range ? bytes.subarray(0, range) : bytes;
}

async function textHead(url: string, signal: AbortSignal): Promise<string | null> {
  const head = await fetchBytes(url, signal, SNIFF_BYTES);
  if (!isTextContent(head, head.length === SNIFF_BYTES)) return null;
  return new TextDecoder().decode(head).slice(0, TEXT_HEAD_CHARS);
}

async function pdfThumbnail(url: string, signal: AbortSignal): Promise<Thumbnail> {
  const controller = new AbortController();
  signal.addEventListener('abort', () => controller.abort(), { once: true });
  let task: Awaited<ReturnType<typeof loadRangedPdf>> = null;
  const fail = () => {
    controller.abort();
    void task?.destroy();
  };
  task = await loadRangedPdf(url, controller, fail, PDF_CANVAS_MAX_BYTES);
  if (!task) throw new Error(i18nT('document.pdf_preview_canceled'));
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({
      scale: PDF_PIXEL_WIDTH / page.getViewport({ scale: 1 }).width,
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return { type: 'image', src: canvas.toDataURL('image/png') };
  } finally {
    void task.destroy();
  }
}

export async function renderThumbnail(
  url: string,
  kind: ThumbnailKind,
  signal: AbortSignal,
): Promise<Thumbnail | null> {
  if (kind === 'pdf') return pdfThumbnail(url, signal);
  const text = await textHead(url, signal);
  if (text === null) return null;
  if (kind === 'text') return { type: 'text', text };
  const article = document.createElement('article');
  article.className = 'markdown-preview';
  article.append(renderMarkdownPreview(text));
  return { type: 'html', html: article.outerHTML };
}
