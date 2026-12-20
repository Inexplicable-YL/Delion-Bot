import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, session } from 'electron';
import { hostPorts } from '../../../core/ports';
import { t as i18nT } from '../../../core/protocol/i18n';

const PRINT_PARTITION = 'document-print';

type ExportRequest =
  | { format: 'pdf'; title: string; html: string }
  | { format: 'docx'; title: string; bytes: Uint8Array }
  | { format: 'md'; title: string; text: string };

const dialogTitles = {
  pdf: 'document.download_pdf',
  docx: 'document.download_word',
  md: 'document.download_markdown',
};

async function exportedContent(request: ExportRequest) {
  if (request.format === 'pdf') return printPdf(request.html);
  if (request.format === 'docx') return request.bytes;
  return request.text;
}

async function printPdf(html: string): Promise<Uint8Array> {
  const directory = await mkdtemp(join(hostPorts().paths.temp(), 'nisyro-print-'));
  const file = join(directory, 'document.html');
  const fileUrl = pathToFileURL(file).href;
  await writeFile(file, html);
  session.fromPartition(PRINT_PARTITION).webRequest.onBeforeRequest((request, respond) =>
    respond({
      cancel: !(
        request.url === fileUrl ||
        request.url.startsWith('data:') ||
        (request.resourceType === 'image' && /^https?:/i.test(request.url))
      ),
    }),
  );
  const window = new BrowserWindow({
    show: false,
    webPreferences: { partition: PRINT_PARTITION, javascript: false, sandbox: true },
  });
  try {
    await window.loadFile(file);
    return await window.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  } finally {
    window.destroy();
    await rm(directory, { recursive: true, force: true });
  }
}

export async function exportDocument(request: ExportRequest): Promise<string | null> {
  const target = await hostPorts().desktop.pickSavePath(hostPorts().workspaceClient(), {
    title: i18nT(dialogTitles[request.format]),
    defaultPath: `${request.title}.${request.format}`,
    extension: request.format,
  });
  if (!target) return null;
  await writeFile(target, await exportedContent(request));
  hostPorts().desktop.reveal(target);
  return target;
}
