import { isTextContent, SNIFF_BYTES } from '../../../../core/protocol/files';
import { renderMarkdownPreview } from './markdown-preview';
import { loadRangedPdf } from '../viewers/pdf-source';
import './markdown-preview.css';

export type ThumbnailKind = 'pdf' | 'docx' | 'xlsx' | 'markdown' | 'text';
export type Thumbnail =
  { type: 'image'; src: string } | { type: 'html'; html: string } | { type: 'text'; text: string };

const PDF_PIXEL_WIDTH = 320;
const PDF_CANVAS_MAX_BYTES = 4 * 1024 * 1024;
const TEXT_HEAD_CHARS = 3000;
const DOCX_HEAD_BLOCKS = 24;
const SHEET_HEAD_ROWS = 24;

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
  if (!task) throw new Error('PDF 预览已取消');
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

async function docxThumbnail(url: string, signal: AbortSignal): Promise<Thumbnail> {
  const { parseAsync, renderDocument } = await import('docx-preview');
  const options = {
    className: `docx-thumbnail-${crypto.randomUUID().slice(0, 8)}`,
    inWrapper: false,
    ignoreWidth: true,
    ignoreHeight: true,
    breakPages: false,
    renderHeaders: false,
    renderFooters: false,
    renderFootnotes: false,
    renderEndnotes: false,
    renderComments: false,
    renderAltChunks: false,
    useBase64URL: true,
  };
  const word = await parseAsync(await fetchBytes(url, signal), options);
  const body = word.documentPart.body;
  body.children = body.children.slice(0, DOCX_HEAD_BLOCKS);
  const holder = document.createElement('div');
  holder.append(...(await renderDocument(word, options)));
  holder.querySelectorAll('a[href]').forEach((link) => link.removeAttribute('href'));
  holder.querySelectorAll('section').forEach((page) => (page.style.padding = '0'));
  return { type: 'html', html: holder.innerHTML };
}

async function sheetThumbnail(url: string, signal: AbortSignal): Promise<Thumbnail | null> {
  const [XLSX, { tableHtml }] = await Promise.all([
    import('xlsx'),
    import('../viewers/SheetPreview'),
  ]);
  const book = XLSX.read(await fetchBytes(url, signal), {
    type: 'array',
    cellHTML: false,
    sheetRows: SHEET_HEAD_ROWS,
    sheets: 0,
  });
  const sheet = book.Sheets[book.SheetNames[0] ?? ''];
  return sheet ? { type: 'html', html: tableHtml(sheet) } : null;
}

export async function renderThumbnail(
  url: string,
  kind: ThumbnailKind,
  signal: AbortSignal,
): Promise<Thumbnail | null> {
  if (kind === 'pdf') return pdfThumbnail(url, signal);
  if (kind === 'docx') return docxThumbnail(url, signal);
  if (kind === 'xlsx') return sheetThumbnail(url, signal);
  const text = await textHead(url, signal);
  if (text === null) return null;
  if (kind === 'text') return { type: 'text', text };
  const article = document.createElement('article');
  article.className = 'markdown-preview';
  article.append(renderMarkdownPreview(text));
  return { type: 'html', html: article.outerHTML };
}
