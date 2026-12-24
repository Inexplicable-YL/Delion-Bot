import { t as i18nT } from '../../../core/protocol/i18n';
import { openAsBlob } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileTypeFromBlob } from 'file-type';
import { fromBufferPromise } from 'yauzl';
import { z } from 'zod';
import type { SkillDependency } from '../../../core/protocol/capabilities';
import { CredentialDecryptionError, hostPorts } from '../../../core/ports';
import { LocalizedError } from '../../../core/errors';

export const DOCUMENT_SKILL = 'document-reading';
export const MINERU_TOKEN = 'mineru-token';
const API = 'https://mineru.net/api/v4';
const FORMATS = new Set(['pdf', 'docx', 'pptx', 'xlsx']);
const FILE_BYTE_LIMIT = 200 * 1024 * 1024;
const POLL_INTERVAL_MS = 3000;
const PARSE_TIMEOUT_MS = 15 * 60 * 1000;

export function documentDependency(): SkillDependency {
  try {
    return { status: hostPorts().secrets.read(MINERU_TOKEN) ? 'ready' : 'missing' };
  } catch (error) {
    if (error instanceof CredentialDecryptionError)
      return { status: 'error', error: error.message };
    throw error;
  }
}

export function documentToken(): string {
  const token = hostPorts().secrets.read(MINERU_TOKEN);
  if (!token)
    throw new LocalizedError(
      'Configure the MinerU token for document reading in Settings › Skills.',
      i18nT('document.please_first_configure_the'),
    );
  return token;
}

const envelopeSchema = z.object({
  code: z.unknown(),
  msg: z.string().optional(),
  data: z.unknown().optional(),
});
const uploadSchema = z.object({ batch_id: z.string(), file_urls: z.array(z.string()).length(1) });
const resultSchema = z.object({
  extract_result: z
    .array(
      z.object({
        state: z.string(),
        full_zip_url: z.string().optional(),
        err_msg: z.string().optional(),
      }),
    )
    .length(1),
});

async function request(token: string, path: string, init: RequestInit = {}) {
  const response = await hostPorts().network.fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (response.status === 401)
    throw new LocalizedError(
      'The MinerU token is invalid or expired. Update it in Settings › Skills.',
      i18nT('document.mineru_token_is_invalid'),
    );
  if (!response.ok)
    throw new LocalizedError(
      `MinerU request failed (HTTP ${response.status}).`,
      i18nT('document.mineru_request_failed_http', {
        value0: response.status,
      }),
    );
  return envelopeSchema.parse(await response.json());
}

async function call<T>(token: string, path: string, schema: z.ZodType<T>, init?: RequestInit) {
  const body = await request(token, path, init);
  if (body.code !== 0)
    throw new Error(`MinerU: ${body.msg ?? 'Request failed'} (${String(body.code)}).`);
  return schema.parse(body.data);
}

export async function verifyDocumentToken(token = documentToken()): Promise<void> {
  await request(token, '/extract/task/00000000-0000-0000-0000-000000000000');
}

export async function saveDocumentToken(token: string): Promise<void> {
  await verifyDocumentToken(token);
  await hostPorts().secrets.write(MINERU_TOKEN, token);
}

export async function removeDocumentToken(): Promise<void> {
  await hostPorts().secrets.remove(MINERU_TOKEN);
}

async function extract(
  token: string,
  path: string,
  name: string,
  ocr: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { batch_id, file_urls } = await call(token, '/file-urls/batch', uploadSchema, {
    method: 'POST',
    ...(signal && { signal }),
    body: JSON.stringify({
      files: [{ name, is_ocr: ocr }],
      model_version: 'vlm',
      language: 'ch',
      enable_formula: true,
      enable_table: true,
    }),
  });
  const upload = await hostPorts().network.fetch(file_urls[0]!, {
    method: 'PUT',
    body: await openAsBlob(path),
    ...(signal && { signal }),
  });
  if (!upload.ok) throw new Error(`Upload to MinerU failed (HTTP ${upload.status}).`);
  const deadline = Date.now() + PARSE_TIMEOUT_MS;
  for (;;) {
    await delay(POLL_INTERVAL_MS, undefined, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    const [result] = (
      await call(
        token,
        `/extract-results/batch/${batch_id}`,
        resultSchema,
        signal ? { signal } : undefined,
      )
    ).extract_result;
    if (result!.state === 'done' && result!.full_zip_url) {
      const archive = await hostPorts().network.fetch(
        result!.full_zip_url,
        signal ? { signal } : undefined,
      );
      if (!archive.ok) throw new Error(`MinerU result download failed (HTTP ${archive.status}).`);
      return Buffer.from(await archive.arrayBuffer());
    }
    if (result!.state === 'failed')
      throw new Error(`MinerU parsing failed: ${result!.err_msg || 'Unknown error'}`);
    if (Date.now() > deadline) throw new Error('MinerU parsing timed out after 15 minutes.');
  }
}

async function unpack(archive: Buffer, output: string, signal?: AbortSignal) {
  await rm(output, { recursive: true, force: true });
  await mkdir(join(output, 'images'), { recursive: true });
  const zip = await fromBufferPromise(archive, { lazyEntries: true });
  let markdown = '';
  const images: string[] = [];
  for await (const entry of zip.eachEntry()) {
    signal?.throwIfAborted();
    const image = /^images\/([\w.-]+)$/.exec(entry.fileName)?.[1];
    if (entry.fileName !== 'full.md' && !image) continue;
    const data = await buffer(await zip.openReadStreamPromise(entry));
    signal?.throwIfAborted();
    if (image) {
      images.push(join(output, 'images', image));
      await writeFile(images.at(-1)!, data);
    } else markdown = data.toString('utf8');
  }
  return { markdown, images };
}

export async function parseDocument(
  token: string,
  input: string,
  output: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if ((await stat(input)).size > FILE_BYTE_LIMIT)
    throw new Error('MinerU accepts files up to 200 MB.');
  const format = (await fileTypeFromBlob(await openAsBlob(input)))?.ext ?? '';
  if (!FORMATS.has(format)) throw new Error('Expected a PDF, Word, PowerPoint, or Excel file.');
  const name = `document.${format}`;
  let parsed = await unpack(await extract(token, input, name, false, signal), output, signal);
  if (!parsed.markdown.trim()) {
    signal?.throwIfAborted();
    parsed = await unpack(await extract(token, input, name, true, signal), output, signal);
  }
  signal?.throwIfAborted();
  const content = join(output, 'content.md');
  await writeFile(content, parsed.markdown);
  return { content, characters: parsed.markdown.length, images: parsed.images };
}
