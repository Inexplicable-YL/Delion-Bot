import { describe, expect, it } from 'vitest';
import type { WorkspaceEntry } from '../../../../../src/modules/workspace/contract';
import {
  documentSurfaceOf,
  documentTabId,
  parseDocumentTabId,
} from '../../../../../src/modules/document/view/tab/tab-id';

const entry = (over: Partial<WorkspaceEntry> & { id: string }): WorkspaceEntry => ({
  parentId: null,
  name: 'a.md',
  kind: 'file',
  sourceId: null,
  updatedAt: '',
  ...over,
});

const remote = '00000000-0000-4000-8000-000000000002:/src/readme.md';

describe('document 标签 id', () => {
  it('一个文件只有一个 id，与用哪种方式打开无关', () => {
    expect(documentTabId('file-1')).toBe('document:file-1');
    expect(documentTabId('/abs/note.md')).toBe('document:/abs/note.md');
    expect(documentTabId('source:mail:1')).toBe('document:source:mail:1');
  });

  it('解析工作区条目与资料引用', () => {
    expect(parseDocumentTabId('document:file-1')).toEqual({ entryId: 'file-1' });
    expect(parseDocumentTabId('document:source:mail:1')).toEqual({ sourceId: 'mail:1' });
  });

  it('拒绝空载荷、别的模块与本工具合并前的旧 id', () => {
    expect(parseDocumentTabId('document:')).toBeNull();
    expect(parseDocumentTabId('document:source:')).toBeNull();
    expect(parseDocumentTabId('chat:s1')).toBeNull();
    expect(parseDocumentTabId('note:file-1')).toBeNull();
    expect(parseDocumentTabId('preview:file-1')).toBeNull();
  });
});

describe('文档表面：编辑还是查看', () => {
  const surface = (name: string, kind: WorkspaceEntry['kind'] = 'file') =>
    documentSurfaceOf('file-1', [entry({ id: 'file-1', name, kind })]);

  it('Markdown 与按内容判定的文本进编辑器', () => {
    expect(surface('a.md')).toBe('editor');
    expect(surface('notes.txt')).toBe('editor');
    expect(surface('Makefile')).toBe('editor');
  });

  it('专用查看器与 HTML 进查看器', () => {
    expect(surface('a.pdf')).toBe('viewer');
    expect(surface('a.docx')).toBe('viewer');
    expect(surface('a.png')).toBe('viewer');
    expect(surface('page.html')).toBe('viewer');
  });

  it('文件夹即使名字像 Markdown 也不进编辑器', () => {
    expect(surface('a.md', 'folder')).toBe('viewer');
  });

  it('不在工作区里的绝对路径按文件名判定', () => {
    expect(documentSurfaceOf('/tmp/a.md', [])).toBe('editor');
    expect(documentSurfaceOf('/tmp/a.pdf', [])).toBe('viewer');
    expect(documentSurfaceOf('relative-id', [])).toBe('viewer');
  });

  it('远端文件只看扩展名，未知扩展名不进编辑器', () => {
    expect(documentSurfaceOf(remote, [])).toBe('editor');
    expect(documentSurfaceOf(remote.slice(0, -3) + '.txt', [])).toBe('viewer');
  });

  it('构造与解析互为逆运算', () => {
    for (const key of ['file-1', 'D:/code/a.md', '/tmp/x', 'C:\\Users\\a', 'a:b'])
      expect(parseDocumentTabId(documentTabId(key))).toEqual({ entryId: key });
  });
});
