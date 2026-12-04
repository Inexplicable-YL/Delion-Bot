import { describe, expect, it } from 'vitest';
import {
  documentTabId,
  parseDocumentTabId,
} from '../../../../../src/modules/document/view/tab/tab-id';

describe('document 标签 id', () => {
  it('一个文件只有一个 id，与用哪种方式打开无关', () => {
    expect(documentTabId('file-1')).toBe('document:file-1');
    expect(documentTabId('/abs/note.md')).toBe('document:/abs/note.md');
  });

  it('解析工作区条目', () => {
    expect(parseDocumentTabId('document:file-1')).toEqual({ entryId: 'file-1' });
    expect(parseDocumentTabId('document:D:/code/a.md')).toEqual({ entryId: 'D:/code/a.md' });
  });

  it('拒绝空载荷、别的模块与本工具合并前的旧 id', () => {
    expect(parseDocumentTabId('document:')).toBeNull();
    expect(parseDocumentTabId('chat:s1')).toBeNull();
    expect(parseDocumentTabId('note:file-1')).toBeNull();
    expect(parseDocumentTabId('preview:file-1')).toBeNull();
  });
  it('构造与解析互为逆运算', () => {
    for (const key of ['file-1', 'D:/code/a.md', '/tmp/x', 'C:\\Users\\a', 'a:b'])
      expect(parseDocumentTabId(documentTabId(key))).toEqual({ entryId: key });
  });
});
