import { withWebTimeout } from './web-timeout';
import { englishError } from '../errors';
import { waitForUser } from '../agent/tools/timeout';
import { htmlToMarkdown } from '@mdream/js';
import { clean } from '@mdream/js/clean';
import { extractionPlugin, filterPlugin } from '@mdream/js/plugins';
import { open } from 'node:fs/promises';
import { readyDocumentReader, type PreparedDocument } from './documents';
import { fetchDeepSeek } from './deepseek';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PAGE_BYTE_LIMIT = 2 * 1024 * 1024;
const DOCUMENT_BYTE_LIMIT = 128 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TEXT_LIMIT = 20000;
const CHARSET_SNIFF_BYTES = 4096;

function declaredCharset(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  const head = Buffer.from(bytes.subarray(0, CHARSET_SNIFF_BYTES)).toString('latin1');
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const charset = /\bcharset\s*=\s*["']?\s*([^"'\s;/>]+)/i.exec(tag);
    if (charset) return charset[1];
    if (!/\bhttp-equiv\s*=\s*["']?\s*content-type/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!content) continue;
    const value = /\bcharset\s*=\s*([^"'\s;]+)/i.exec(content[1] ?? content[2] ?? content[3] ?? '');
    if (value) return value[1];
  }
  return undefined;
}

interface WebPageContent {
  source: { url: string; fetchedAt: string };
  title: string | null;
  contentType: string;
  text: string;
  totalCharacters: number;
  nextOffset: number | null;
  truncated: boolean;
  readable?: false;
  document?: PreparedDocument;
  note?: string;
}

export async function fetchWebPage(
  rawUrl: string,
  offset = 0,
  deepseek?: { apiKey: string },
  {
    approve,
    signal,
    fetchPage = fetch,
    sessionId,
  }: {
    approve?: (url: string, service?: 'DeepSeek') => Promise<boolean>;
    signal?: AbortSignal;
    fetchPage?: (url: URL, options: RequestInit) => Promise<Response>;
    sessionId?: string;
  } = {},
): Promise<WebPageContent> {
  return withWebTimeout(signal, async (signal) => {
    const fetchedAt = new Date().toISOString();
    const finish = (
      url: URL,
      title: string | null,
      contentType: string,
      fullText: string,
      bytesTruncated: boolean,
      extraNotes: string[] = [],
    ): WebPageContent => {
      const notes = [...extraNotes];
      if (bytesTruncated)
        notes.push('The page exceeded the 2 MB read limit, so the content may be incomplete');
      const nextOffset = offset + TEXT_LIMIT < fullText.length ? offset + TEXT_LIMIT : null;
      if (nextOffset !== null)
        notes.push(
          `The page has ${fullText.length} characters; this result returns characters ${offset}–${nextOffset}. Pass offset=${nextOffset} to read on.`,
        );
      return {
        source: { url: url.toString(), fetchedAt },
        title,
        contentType,
        text: fullText.slice(offset, offset + TEXT_LIMIT),
        totalCharacters: fullText.length,
        nextOffset,
        truncated: bytesTruncated,
        ...(notes.length ? { note: notes.join('; ') } : {}),
      };
    };
    let url = httpUrl(rawUrl);
    const authorize = async (target: URL, service?: 'DeepSeek') => {
      signal?.throwIfAborted();
      if (approve && !(await waitForUser(() => approve(target.toString(), service))))
        throw new Error('Reading the web page was not approved');
      signal?.throwIfAborted();
    };
    if (deepseek && !looksLikePdfUrl(url)) {
      await authorize(url, 'DeepSeek');
      try {
        const page = await fetchDeepSeek(url.toString(), deepseek.apiKey, signal);
        if (page.text.trim())
          return finish(url, page.title, 'text/markdown', page.text.replace(/\r\n/g, '\n'), false);
      } catch {}
    }
    let response: Response | null = null;
    for (let hop = 0; ; hop += 1) {
      await authorize(url);
      response = await fetchPage(url, {
        credentials: 'omit',
        redirect: 'manual',
        headers: {
          'user-agent': BROWSER_UA,
          accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal,
      });
      const location =
        response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) break;
      await response.body?.cancel();
      if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects');
      url = httpUrl(new URL(location, url).toString());
    }
    if (!response!.ok) throw new Error(`The web request failed (HTTP ${response!.status})`);
    const contentType = response!.headers.get('content-type') ?? '';
    const peeked = await peekResponse(response!);
    const looksLikePdf =
      contentType.toLowerCase().includes('pdf') ||
      new TextDecoder('latin1').decode(peeked.prefix.subarray(0, 5)) === '%PDF-';
    if (looksLikePdf) {
      try {
        const document = await readyDocumentReader().prepare(
          (path) => saveDocument(peeked.response, path, signal),
          sessionId,
          signal,
        );
        return {
          ...finish(url, null, contentType || 'application/pdf', '', false),
          readable: false,
          document,
          note: 'The URL returned a PDF and MinerU parsed the full file. Use the document-reading skill to read the Markdown at document.content and the images in document.images; do not call prepare_document again. Call delion release_document with document.jobId when finished.',
        };
      } catch (error) {
        throw englishError(error);
      } finally {
        await peeked.response.body?.cancel().catch(() => {});
      }
    }
    if (/^(image|audio|video)\//i.test(contentType)) {
      await peeked.response.body?.cancel();
      throw new Error('The URL is a media file, not a web page');
    }
    const { bytes, truncated: bytesTruncated } = await readCapped(peeked.response);
    const charset = /;\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    const declared = charset ? (charset[1] ?? charset[2]) : declaredCharset(bytes);
    let source: string;
    try {
      source = new TextDecoder(declared).decode(bytes);
    } catch {
      source = new TextDecoder().decode(bytes);
    }
    const isMarkup = /text\/html|application\/xhtml/i.test(contentType) || !contentType;
    const { title, text } = isMarkup
      ? htmlToPage(source, url.toString())
      : { title: null, text: source };
    const normalized = text.replace(/\r\n/g, '\n');
    return finish(url, title, contentType || 'text/html', normalized, bytesTruncated);
  });
}

async function peekResponse(response: Response) {
  if (!response.body) return { response, prefix: new Uint8Array() };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (length < 5) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  const prefix = Buffer.concat(chunks);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { response: new Response(body, { headers: response.headers }), prefix };
}

async function saveDocument(response: Response, path: string, signal?: AbortSignal): Promise<void> {
  if (Number(response.headers.get('content-length')) > DOCUMENT_BYTE_LIMIT)
    throw new Error(
      'The document exceeds the 128 MiB download limit, so the truncated content was not parsed',
    );
  const reader = response.body?.getReader();
  const file = await open(path, 'wx');
  let length = 0;
  try {
    if (!reader) throw new Error('The document response was empty');
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      signal?.throwIfAborted();
      length += value.length;
      if (length > DOCUMENT_BYTE_LIMIT)
        throw new Error(
          'The document exceeds the 128 MiB download limit, so the truncated content was not parsed',
        );
      await file.writeFile(value);
    }
  } finally {
    await file.close();
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

const looksLikePdfUrl = (url: URL) => /\.pdf$/i.test(url.pathname);

function httpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Only http(s) URLs are supported');
  return url;
}

async function readCapped(response: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body)
    return { bytes: new Uint8Array(await response.arrayBuffer()), truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > PAGE_BYTE_LIMIT) {
      chunks.push(value.subarray(0, PAGE_BYTE_LIMIT - length));
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

function htmlToPage(html: string, origin: string): { title: string | null; text: string } {
  let title: string | null = null;
  const text = htmlToMarkdown(html, {
    origin,
    clean: clean(),
    plugins: [
      extractionPlugin({
        title: (element) => {
          title = element.textContent.trim() || null;
        },
      }),
      filterPlugin({
        exclude: ['nav', 'footer', 'script', 'style', 'noscript', 'svg', 'template'],
      }),
    ],
  });
  return { title, text };
}
