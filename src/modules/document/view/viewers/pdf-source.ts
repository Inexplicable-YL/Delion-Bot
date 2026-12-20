import { t as i18nT } from '../../../../core/protocol/i18n';
import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  type PDFDocumentLoadingTask,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

declare const __PDF_ASSET_DIR__: string;
GlobalWorkerOptions.workerSrc = workerUrl;
const INITIAL_RANGE_BYTES = 64 * 1024;

export async function loadRangedPdf(
  url: string,
  controller: AbortController,
  fail: (error: unknown) => void,
  canvasMaxAreaInBytes: number,
): Promise<PDFDocumentLoadingTask | null> {
  const assetBase = new URL(
    import.meta.env.DEV ? '/@fs/' + __PDF_ASSET_DIR__ + '/' : './pdfjs/',
    document.baseURI,
  ).href;
  const initial = await fetch(url, {
    headers: { Range: `bytes=0-${INITIAL_RANGE_BYTES - 1}` },
    signal: controller.signal,
  });
  const length = Number(initial.headers.get('content-range')?.split('/')[1]);
  if (initial.status !== 206 || !Number.isSafeInteger(length) || length <= 0)
    throw new Error(i18nT('document.unable_to_read_pdf'));
  const bytes = new Uint8Array(await initial.arrayBuffer());
  if (controller.signal.aborted) return null;
  const range = new PDFDataRangeTransport(length, bytes, true);
  range.requestDataRange = (begin, end) => {
    void fetch(url, {
      headers: { Range: `bytes=${begin}-${end - 1}` },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status !== 206)
          throw new Error(i18nT('document.pdf_segmented_reading_failed'));
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.length !== end - begin) throw new Error(i18nT('document.pdf_segmented_data_is'));
        if (!controller.signal.aborted) range.onDataRange(begin, data);
      })
      .catch(fail);
  };
  range.abort = () => controller.abort();
  return getDocument({
    range,
    cMapUrl: assetBase + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetBase + 'standard_fonts/',
    wasmUrl: assetBase + 'wasm/',
    disableAutoFetch: true,
    disableStream: true,
    canvasMaxAreaInBytes,
  });
}
