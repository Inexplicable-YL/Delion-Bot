// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  removeLink,
  selectionFormat,
  setBlockType,
  setLink,
  toggleInline,
} from '../../../../../src/modules/document/view/edit/markdown-format';

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(doc: string, from: number, to: number) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.range(from, to),
    extensions: [markdown({ base: markdownLanguage })],
  });
  view = new EditorView({ state, parent: document.body });
  return view;
}

function sync(editor: EditorView) {
  ensureSyntaxTree(editor.state, editor.state.doc.length, 5000);
  return selectionFormat(editor.state);
}

describe('markdown-format', () => {
  it('粗体可以来回切换，选区始终停在文字上', () => {
    const editor = mount('一段 文字 结尾', 3, 5);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('一段 **文字** 结尾');
    expect(sync(editor).bold).toBe(true);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('一段 文字 结尾');
    expect(
      editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to),
    ).toBe('文字');
  });

  it('只取消选中部分的粗体，两侧保持粗体', () => {
    const editor = mount('**模型驱动 循环**', 4, 6);
    sync(editor);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('**模型**驱动 **循环**');
    const { from, to } = editor.state.selection.main;
    expect(editor.state.sliceDoc(from, to)).toBe('驱动');

    const edge = mount('**模型 驱动**', 5, 7);
    sync(edge);
    toggleInline(edge, 'StrongEmphasis');
    expect(edge.state.sliceDoc()).toBe('**模型** 驱动');
    edge.destroy();
  });

  it('将斜体内的混合选区统一加粗，再取消粗体并保留斜体', () => {
    const doc = '*前面 **已有粗体** 后面*';
    const editor = mount(doc, 1, doc.length - 1);
    expect(sync(editor)).toMatchObject({ bold: false, italic: true });
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('***前面 已有粗体 后面***');
    expect(sync(editor)).toMatchObject({ bold: true, italic: true });
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('*前面 已有粗体 后面*');
  });

  it('粗体内的混合斜体选区使用相同规则', () => {
    const doc = '**前面 *已有斜体* 后面**';
    const editor = mount(doc, 2, doc.length - 2);
    expect(sync(editor)).toMatchObject({ bold: true, italic: false });
    toggleInline(editor, 'Emphasis');
    expect(editor.state.sliceDoc()).toBe('***前面 已有斜体 后面***');
    expect(sync(editor)).toMatchObject({ bold: true, italic: true });
    toggleInline(editor, 'Emphasis');
    expect(editor.state.sliceDoc()).toBe('**前面 已有斜体 后面**');
  });

  it('合并两侧已有的粗体，取消时保留选区外的粗体', () => {
    const doc = '**甲乙** 丙丁 **戊己**';
    const editor = mount(doc, doc.indexOf('乙'), doc.indexOf('己'));
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('**甲乙 丙丁 戊己**');
    expect(sync(editor).bold).toBe(true);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('**甲**乙 丙丁 戊**己**');
  });

  it('仅有空格相隔的多个粗体片段可以一起取消', () => {
    const doc = '**左侧** **右侧**';
    const editor = mount(doc, 2, doc.length - 2);
    expect(sync(editor).bold).toBe(true);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('左侧 右侧');
  });

  it('混合选区跨过链接边界时保留链接与未选中文字', () => {
    const doc = '[**甲乙** 和正文](https://example.com) 外部';
    const editor = mount(doc, doc.indexOf('乙'), doc.indexOf('部'));
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('[**甲乙 和正文**](https://example.com) **外**部');
    expect(sync(editor).bold).toBe(true);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('[**甲**乙 和正文](https://example.com) 外部');
  });

  it('不会把嵌套斜体的分隔符写成正文', () => {
    const doc = '**both *bold italic* end**';
    const from = doc.indexOf('bold') + 1;
    const editor = mount(doc, from, from + 1);
    for (let cycle = 0; cycle < 4; cycle++) toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe(doc);
  });

  it('引用块里转换块类型保留引用前缀', () => {
    const editor = mount('> - 条目', 0, 6);
    setBlockType(editor, 'heading2');
    expect(editor.state.sliceDoc()).toBe('> ## 条目');
  });

  it('跨行加粗按行包裹，不吞掉列表标记和首尾空白', () => {
    const editor = mount('- 甲乙 \n- 丙丁', 0, '- 甲乙 \n- 丙丁'.length);
    toggleInline(editor, 'StrongEmphasis');
    expect(editor.state.sliceDoc()).toBe('- **甲乙** \n- **丙丁**');
  });

  it('块类型转换替换原有前缀并为编号列表重新编号', () => {
    const doc = '# 标题\n- [x] 待办\n\n正文';
    const editor = mount(doc, 0, doc.length);
    expect(sync(editor).block).toBe('heading1');
    setBlockType(editor, 'ordered');
    expect(editor.state.sliceDoc()).toBe('1. 标题\n2. 待办\n\n3. 正文');
    setBlockType(editor, 'paragraph');
    expect(editor.state.sliceDoc()).toBe('标题\n待办\n\n正文');
  });

  it('添加链接后可以移除，只留下文字', () => {
    const editor = mount('看 官网 吧', 2, 4);
    setLink(editor, 'https://example.com/a b');
    expect(editor.state.sliceDoc()).toBe('看 [官网](https://example.com/a%20b) 吧');
    expect(sync(editor).link).toBe(true);
    removeLink(editor);
    expect(editor.state.sliceDoc()).toBe('看 官网 吧');
  });
});
