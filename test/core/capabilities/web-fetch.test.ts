import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchWebPage } from '../../../src/core/capabilities/web-fetch';
import {
  prepareDocumentFile,
  releaseDocumentResource,
} from '../../../src/modules/document/main/resource-job';
import { provideTestHostPorts } from '../host-mock';
import { documentReader, registerDocumentReader } from '../../../src/core/capabilities/documents';

const profile = vi.hoisted(() => ({ root: '' }));
profile.root = mkdtempSync(join(tmpdir(), 'delion-web-document-'));
vi.mock('../../../src/modules/document/main/mineru', async () => {
  const { copyFile, mkdir } = await import('node:fs/promises');
  return {
    DOCUMENT_SKILL: 'document-reading',
    documentToken: () => 'token',
    parseDocument: async (_token: string, input: string, output: string) => {
      await mkdir(output);
      await copyFile(input, join(output, 'content.md'));
      return { content: join(output, 'content.md'), characters: 0, images: [] };
    },
  };
});

provideTestHostPorts({ paths: { userData: () => profile.root, temp: () => profile.root } });
registerDocumentReader({
  skill: 'document-reading',
  dependency: () => ({ status: 'ready' }),
  verify: async () => {},
  prepare: prepareDocumentFile,
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
afterAll(() => rm(profile.root, { recursive: true, force: true }));

describe('web_fetch', () => {
  it('passes cancellation into PDF preparation', async () => {
    const reader = documentReader()!;
    const prepare = vi.fn(
      (_write: (path: string) => Promise<void>, _sessionId?: string, signal?: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    registerDocumentReader({ ...reader, prepare });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('%PDF-', {
          headers: { 'content-type': 'application/pdf' },
        }),
      ),
    );
    try {
      const controller = new AbortController();
      const pending = fetchWebPage('https://example.com/report', 0, undefined, {
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
      const rejection = expect(pending).rejects.toThrow();
      controller.abort();
      await rejection;
      expect(prepare.mock.calls[0]?.[2]?.aborted).toBe(true);
    } finally {
      registerDocumentReader(reader);
    }
  });
  it('honors a quoted charset parameter when decoding the response', async () => {
    const bytes = Buffer.from('<p>caf\xe9</p>', 'latin1');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(bytes, {
          headers: { 'content-type': 'text/html; charset="windows-1252"' },
        }),
      ),
    );
    expect((await fetchWebPage('https://example.com/cafe')).text).toContain('café');
  });
  it('rejects media responses regardless of Content-Type casing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(Uint8Array.of(0, 1, 2), {
          headers: { 'content-type': 'Image/PNG' },
        }),
      ),
    );
    await expect(fetchWebPage('https://example.com/image')).rejects.toThrow('media file');
  });
  it('honors a meta charset declaration when the response header has no charset', async () => {
    const bytes = Buffer.concat([
      Buffer.from('<html><head><meta charset="gbk"><title>页面</title></head><body><p>'),
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
      Buffer.from('</p></body></html>'),
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(bytes, { headers: { 'content-type': 'text/html' } })),
    );
    expect((await fetchWebPage('https://example.com/gbk')).text).toContain('中文');
  });
  it('honors an http-equiv charset declaration and UTF-16 BOM', async () => {
    const legacy = Buffer.from(
      '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><p>caf\xe9</p>',
      'latin1',
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(legacy, { headers: { 'content-type': 'text/html' } })),
    );
    expect((await fetchWebPage('https://example.com/legacy')).text).toContain('café');

    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<p>你好</p>', 'utf16le')]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(utf16, { headers: { 'content-type': 'text/html' } })),
    );
    expect((await fetchWebPage('https://example.com/utf16')).text).toContain('你好');
  });
  it('直接调用时等待批准也不消耗网络预算', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const approval = Promise.withResolvers<boolean>();
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response('approved', { headers: { 'content-type': 'text/plain' } }));
    vi.stubGlobal('fetch', fetch);
    const pending = fetchWebPage('https://example.com', 0, undefined, {
      approve: async () => approval.promise,
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetch).not.toHaveBeenCalled();
    approval.resolve(true);
    await expect(pending).resolves.toMatchObject({ text: 'approved' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('保留标题、链接、表格与代码，过滤导航和脚本', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          `
      <html><head><title>资料 &amp; 示例</title></head><body>
      <nav>导航内容</nav><main><h1>说明</h1><p><a href="./guide">指南</a></p>
      <table><tr><th>名称</th><th>价格</th></tr><tr><td>A</td><td>免费</td></tr></table>
      <pre><code class="language-js">const x = 1;</code></pre>
      <script>脚本内容</script></main><footer>页脚内容</footer></body></html>
    `,
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        ),
      ),
    );
    const page = await fetchWebPage('https://example.com/docs/page');
    expect(page.title).toBe('资料 & 示例');
    expect(page.text).toContain('# 说明');
    expect(page.text).toContain('[指南](https://example.com/docs/guide)');
    expect(page.text).toContain('| 名称 | 价格 |');
    expect(page.text).toContain('```js\nconst x = 1;\n```');
    expect(page.text).not.toMatch(/导航内容|脚本内容|页脚内容/);
  });

  it('相对链接基于重定向后的地址解析，Markdown 可按 offset 续读', async () => {
    const html = '<p><a href="guide">指南</a></p><p>' + '正文'.repeat(11000) + '</p>';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async (url: URL) =>
          url.pathname === '/start'
            ? new Response(null, { status: 302, headers: { location: '/docs/page' } })
            : new Response(html, { headers: { 'content-type': 'text/html' } }),
        ),
    );
    const first = await fetchWebPage('https://example.com/start');
    const second = await fetchWebPage('https://example.com/start', first.nextOffset!);
    expect(first.source.url).toBe('https://example.com/docs/page');
    expect(first.text).toContain('[指南](https://example.com/docs/guide)');
    expect(first.nextOffset).toBe(20000);
    expect(second.nextOffset).toBeNull();
    expect((first.text + second.text).length).toBe(first.totalCharacters);
    expect(first.truncated).toBe(false);
  });

  it('请求批准时在发出重定向请求前检查跳转目标', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'https://docs.example.com/page' } }),
      );
    vi.stubGlobal('fetch', fetch);
    const approve = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(
      fetchWebPage('https://example.com/start', 0, undefined, { approve }),
    ).rejects.toThrow('not approved');
    expect(approve.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/start',
      'https://docs.example.com/page',
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('纯文本保持原样，PDF 返回完整临时任务而不在主进程解析', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response('普通 <文本>', { headers: { 'content-type': 'text/plain' } }),
        )
        .mockResolvedValueOnce(
          new Response('%PDF-', { headers: { 'content-type': 'application/pdf' } }),
        ),
    );
    expect((await fetchWebPage('https://example.com/text')).text).toBe('普通 <文本>');
    const pdf = await fetchWebPage('https://example.com/file.pdf');
    expect(pdf).toMatchObject({
      title: null,
      text: '',
      readable: false,
      nextOffset: null,
      truncated: false,
      document: { jobId: expect.stringMatching(/^job-/) },
    });
    expect(await readFile(pdf.document!.content, 'utf8')).toBe('%PDF-');
    await releaseDocumentResource(pdf.document!.jobId);
  });

  it('识别分块响应中的 PDF 文件头，并保留超过网页 2 MiB 上限的完整文件', async () => {
    const contents = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(2 * 1024 * 1024 + 10, 65),
    ]);
    const chunks = [contents.subarray(0, 2), contents.subarray(2, 5), contents.subarray(5)];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            pull(controller) {
              const chunk = chunks.shift();
              if (chunk) controller.enqueue(chunk);
              else controller.close();
            },
          }),
          { headers: { 'content-type': 'application/octet-stream' } },
        ),
      ),
    );
    const pdf = await fetchWebPage('https://example.com/download');
    expect(pdf.readable).toBe(false);
    expect(pdf.truncated).toBe(false);
    expect((await readFile(pdf.document!.content)).equals(contents)).toBe(true);
    await releaseDocumentResource(pdf.document!.jobId);
  });

  it('PDF 重定向只下载一次，任务记录最终来源地址', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: '/download' } }),
      )
      .mockResolvedValueOnce(
        new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }),
      );
    vi.stubGlobal('fetch', fetch);
    const pdf = await fetchWebPage('https://example.com/start');
    expect(pdf.source.url).toBe('https://example.com/download');
    expect(fetch).toHaveBeenCalledTimes(2);
    await releaseDocumentResource(pdf.document!.jobId);
  });

  it('下载中断时清理未完成任务', async () => {
    let pulls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            pull(controller) {
              if (pulls++ === 0) controller.enqueue(Buffer.from('%PDF-1.7'));
              else controller.error(new Error('download interrupted'));
            },
          }),
          { headers: { 'content-type': 'application/pdf' } },
        ),
      ),
    );
    await expect(fetchWebPage('https://example.com/file')).rejects.toThrow('download interrupted');
    expect(await readdir(join(profile.root, 'delion-document-reading'))).toEqual([]);
  });

  it('PDF 超过下载上限时明确失败，不留下截断文件', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('%PDF-', {
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(128 * 1024 * 1024 + 1),
          },
        }),
      ),
    );
    await expect(fetchWebPage('https://example.com/large')).rejects.toThrow('128 MiB');
    expect(await readdir(join(profile.root, 'delion-document-reading'))).toEqual([]);
  });

  it('普通网页仍按 2 MiB 截断并说明内容不完整', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('x'.repeat(2 * 1024 * 1024 + 1), {
          headers: { 'content-type': 'text/plain' },
        }),
      ),
    );
    expect(await fetchWebPage('https://example.com/text')).toMatchObject({
      truncated: true,
      totalCharacters: 2 * 1024 * 1024,
      note: expect.stringContaining('may be incomplete'),
    });
  });

  it('注册 DeepSeek 且开启网页读取时优先走官方抓取', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ title: 'DeepSeek 标题', content: '正文'.repeat(11000) }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const page = await fetchWebPage('https://example.com/page', 0, { apiKey: 'sk-test' });
    expect(page).toMatchObject({ title: 'DeepSeek 标题', contentType: 'text/markdown' });
    expect(page.nextOffset).toBe(20000);
    expect(page.text).toHaveLength(20000);
    expect(page.source.url).toBe('https://example.com/page');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.deepseek.com/v1/tools/fetch');
  });

  it('DeepSeek 取不到正文时回退本地抓取', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"not found"}}', { status: 404 }))
      .mockResolvedValueOnce(
        new Response('<p>本地正文</p>', { headers: { 'content-type': 'text/html' } }),
      );
    vi.stubGlobal('fetch', fetch);
    const page = await fetchWebPage('https://example.com/page', 0, { apiKey: 'sk-test' });
    expect(page.text).toContain('本地正文');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
