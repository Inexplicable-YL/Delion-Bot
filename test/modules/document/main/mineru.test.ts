import { mkdtempSync } from 'node:fs';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { provideTestHostPorts } from '../../../core/host-mock';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
import { hostPorts } from '../../../../src/core/ports';
import {
  MINERU_TOKEN,
  documentDependency,
  documentToken,
  parseDocument,
  removeDocumentToken,
  saveDocumentToken,
} from '../../../../src/modules/document/main/mineru';

const root = mkdtempSync(join(tmpdir(), 'nisyro-mineru-'));
const pdf = join(root, 'paper.pdf');
const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
provideTestHostPorts({ network: { fetch } });

afterAll(() => rm(root, { recursive: true, force: true }));

beforeEach(async () => {
  fetch.mockReset();
  await hostPorts().secrets.remove(MINERU_TOKEN);
  await writeFile(pdf, '%PDF-1.4\n%test\n');
});

async function archive(files: Record<string, string>) {
  const zip = new ZipFile();
  for (const [name, text] of Object.entries(files)) zip.addBuffer(Buffer.from(text), name);
  zip.end();
  return buffer(zip.outputStream);
}

function api(results: Buffer[]) {
  const uploads: RequestInit[] = [];
  const created: unknown[] = [];
  let batch = 0;
  fetch.mockImplementation(async (url, init) => {
    if (url.endsWith('/file-urls/batch')) {
      created.push(JSON.parse(String(init?.body)));
      batch += 1;
      return Response.json({
        code: 0,
        data: { batch_id: `b${batch}`, file_urls: [`https://upload.test/${batch}`] },
      });
    }
    if (url.startsWith('https://upload.test/')) {
      uploads.push(init!);
      return new Response(null, { status: 200 });
    }
    const id = /extract-results\/batch\/b(\d+)$/.exec(url)?.[1];
    if (id)
      return Response.json({
        code: 0,
        data: {
          extract_result: [{ state: 'done', full_zip_url: `https://result.test/${id}` }],
        },
      });
    const result = /^https:\/\/result\.test\/(\d+)$/.exec(url)?.[1];
    if (result) return new Response(new Uint8Array(results[Number(result) - 1]!));
    return new Response(null, { status: 404 });
  });
  return { uploads, created };
}

it('只保存校验通过的 Token，并据此报告依赖状态', async () => {
  expect(documentDependency()).toEqual({ status: 'missing' });
  expect(() => documentToken()).toThrow('MinerU Token');
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(saveDocumentToken('bad')).rejects.toThrow('无效或已过期');
  expect(documentDependency()).toEqual({ status: 'missing' });
  fetch.mockResolvedValueOnce(Response.json({ code: -60012, msg: 'task not found' }));
  await saveDocumentToken('good');
  expect(fetch).toHaveBeenLastCalledWith(
    'https://mineru.net/api/v4/extract/task/00000000-0000-0000-0000-000000000000',
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer good' }),
    }),
  );
  expect(documentToken()).toBe('good');
  expect(documentDependency()).toEqual({ status: 'ready' });
  await removeDocumentToken();
  expect(documentDependency()).toEqual({ status: 'missing' });
});

it('上传原文件，只解出 full.md 和图片，并写成 content.md', async () => {
  const { uploads, created } = api([
    await archive({
      'full.md': '# 标题\n\n![](images/a.png)',
      'images/a.png': 'png',
      'layout.json': '{}',
    }),
  ]);
  const output = join(root, 'output-text');
  const parsed = await parseDocument('token', pdf, output);
  expect(parsed).toEqual({
    content: join(output, 'content.md'),
    characters: '# 标题\n\n![](images/a.png)'.length,
    images: [join(output, 'images', 'a.png')],
  });
  expect(await readFile(parsed.content, 'utf8')).toBe('# 标题\n\n![](images/a.png)');
  expect((await readdir(output)).sort()).toEqual(['content.md', 'images']);
  expect(created).toEqual([
    expect.objectContaining({ files: [{ name: 'document.pdf', is_ocr: false }] }),
  ]);
  expect(uploads[0]).toMatchObject({ method: 'PUT' });
  expect(uploads[0]!.headers).toBeUndefined();
});

it('没有提取到文字时改用 OCR 再解析一次', async () => {
  const { created } = api([
    await archive({ 'full.md': '  \n' }),
    await archive({ 'full.md': '扫描件文字' }),
  ]);
  const parsed = await parseDocument('token', pdf, join(root, 'output-ocr'));
  expect(created).toEqual([
    expect.objectContaining({ files: [{ name: 'document.pdf', is_ocr: false }] }),
    expect.objectContaining({ files: [{ name: 'document.pdf', is_ocr: true }] }),
  ]);
  expect(await readFile(parsed.content, 'utf8')).toBe('扫描件文字');
});

it('passes the abort signal to every network request', async () => {
  api([await archive({ 'full.md': '正文' })]);
  const controller = new AbortController();
  await parseDocument('token', pdf, join(root, 'output-signal'), controller.signal);
  for (const [, init] of fetch.mock.calls) expect(init?.signal).toBe(controller.signal);
});

it('does not start parsing when already cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    parseDocument('token', pdf, join(root, 'output-cancelled'), controller.signal),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('解析失败或格式不支持时报错且不上传', async () => {
  const text = join(root, 'notes.txt');
  await writeFile(text, 'plain text');
  await expect(parseDocument('token', text, join(root, 'output-txt'))).rejects.toThrow(
    'Expected a PDF',
  );
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockImplementation(async (url) =>
    url.endsWith('/file-urls/batch')
      ? Response.json({ code: 0, data: { batch_id: 'b', file_urls: ['https://upload.test/1'] } })
      : url.startsWith('https://upload.test/')
        ? new Response(null, { status: 200 })
        : Response.json({
            code: 0,
            data: { extract_result: [{ state: 'failed', err_msg: 'broken file' }] },
          }),
  );
  await expect(parseDocument('token', pdf, join(root, 'output-failed'))).rejects.toThrow(
    'broken file',
  );
});
