import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/core/remote/operations', () => ({
  statRemoteFile: vi.fn(),
  readRemoteRange: vi.fn(),
}));
vi.mock('../../../../src/core/remote/helper', () => ({
  helperSession: vi.fn(),
}));

import { remoteAssetUrl } from '../../../../src/modules/remotes/contract';
import {
  readRemoteDocument,
  saveRemoteDocument,
} from '../../../../src/modules/remotes/main/documents';
import { readRemoteRange, statRemoteFile } from '../../../../src/core/remote/operations';
import { helperSession, type HelperSession } from '../../../../src/core/remote/helper';

const target = { host: 'user@host', port: null, keyPath: null };
const stat = vi.mocked(statRemoteFile);
const read = vi.mocked(readRemoteRange);
const entry = (size: number, modifiedAt: number | null = 1000) => ({
  name: 'file',
  directory: false,
  size,
  modifiedAt,
});

describe('远端文件预览', () => {
  beforeEach(() => vi.clearAllMocks());

  it('小文本可编辑，大文本截断并只读', async () => {
    stat.mockResolvedValue(entry(5));
    read.mockResolvedValue(Buffer.from('hello'));
    const doc = await readRemoteDocument('p-1', target, '/home/u/proj/a.txt');
    expect(read).toHaveBeenCalledWith(target, '/home/u/proj/a.txt', 0, 5);
    expect(doc).toMatchObject({
      title: 'a.txt',
      format: 'text',
      text: 'hello',
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(doc.readOnly).toBeUndefined();

    stat.mockResolvedValue(entry(9 * 1024 * 1024, 2000));
    read.mockResolvedValue(Buffer.from('head'));
    const big = await readRemoteDocument('p-1', target, '/home/u/proj/b.txt');
    expect(read).toHaveBeenCalledWith(target, '/home/u/proj/b.txt', 0, 1024 * 1024);
    expect(big).toMatchObject({ text: 'head', readOnly: true, truncated: true });
    expect(big.revision).toBe('2000-9437184');
  });

  it('远端保存发现同尺寸的外部修改时保留文件，版本匹配时写入', async () => {
    const root = '/home/u/proj';
    const path = `${root}/Makefile`;
    const scopedFile = vi.fn().mockResolvedValue({});
    vi.mocked(helperSession).mockReturnValue({ scopedFile } as unknown as HelperSession);
    stat.mockResolvedValue(entry(5));
    read.mockResolvedValue(Buffer.from('hello'));
    const initial = await readRemoteDocument('p-1', target, path);
    read.mockResolvedValue(Buffer.from('other'));
    await expect(
      saveRemoteDocument('p-1', target, root, path, 'draft', initial.revision!),
    ).rejects.toThrow('文件已在远端修改');
    expect(scopedFile).not.toHaveBeenCalled();

    const current = await readRemoteDocument('p-1', target, path);
    const saved = await saveRemoteDocument('p-1', target, root, path, 'draft', current.revision!);
    expect(scopedFile).toHaveBeenCalledWith(
      root,
      { action: 'write', path: 'Makefile', content: 'draft', writable: true },
      expect.any(AbortSignal),
    );
    read.mockResolvedValue(Buffer.from('draft'));
    expect((await readRemoteDocument('p-1', target, path)).revision).toBe(saved);
  });

  it('PDF/Office 只给按 Range 分块的地址，字节不拉回本地', async () => {
    stat.mockResolvedValue(entry(2048, 7));
    const pdf = await readRemoteDocument('p-1', target, '/home/u/proj/manual.pdf');
    expect(pdf.previewUrl).toBe(
      'delion-resource://remote/p-1?path=%2Fhome%2Fu%2Fproj%2Fmanual.pdf&v=7-2048',
    );
    expect(pdf.format).toBe('pdf');
    expect(pdf.mime).toBe('application/pdf');
    expect(pdf.bytes).toBeUndefined();

    const docx = await readRemoteDocument('p-1', target, '/home/u/proj/a.docx');
    expect(docx.format).toBe('docx');
    expect(docx.mime).toContain('wordprocessingml');
    const pptx = await readRemoteDocument('p-1', target, '/home/u/proj/slides.pptx');
    expect(pptx).toMatchObject({
      format: 'pptx',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      previewUrl: 'delion-resource://remote/p-1?path=%2Fhome%2Fu%2Fproj%2Fslides.pptx&v=7-2048',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('图片在上限内直传字节，超过上限直接报错', async () => {
    stat.mockResolvedValue(entry(4, 3));
    read.mockResolvedValue(Buffer.from([1, 2, 3, 4]));
    const image = await readRemoteDocument('p-1', target, '/home/u/proj/logo.png');
    expect(image.format).toBe('image');
    expect([...(image.bytes ?? [])]).toEqual([1, 2, 3, 4]);
    expect(image.mime).toBe('image/png');

    stat.mockResolvedValue(entry(40 * 1024 * 1024));
    await expect(readRemoteDocument('p-1', target, '/home/u/proj/huge.png')).rejects.toThrow(
      '预览上限',
    );
  });
});

describe('远端 Markdown 的相对图片', () => {
  it('按 Markdown 所在目录解析；越界的相对路径保持原样', () => {
    expect(remoteAssetUrl('p-1', '/home/u/proj', '/home/u/proj/docs/a.md', 'img/x.png')).toBe(
      'delion-resource://remote-raw/p-1?path=%2Fhome%2Fu%2Fproj%2Fdocs%2Fimg%2Fx.png',
    );
    expect(remoteAssetUrl('p-1', '/home/u/proj', '/home/u/proj/docs/a.md', '../top.png')).toBe(
      'delion-resource://remote-raw/p-1?path=%2Fhome%2Fu%2Fproj%2Ftop.png',
    );
    expect(remoteAssetUrl('p-1', '/home/u/proj', '/home/u/proj/a.md', '../../etc/passwd')).toBe(
      '../../etc/passwd',
    );
    expect(remoteAssetUrl('p-1', '/home/u/proj', '/home/u/proj/a.md', 'https://x/y.png')).toBe(
      'https://x/y.png',
    );
  });
});
