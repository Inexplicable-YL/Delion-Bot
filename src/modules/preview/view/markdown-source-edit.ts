import { markdownLanguage } from '@codemirror/lang-markdown';
import type { MarkdownSelection } from './markdown-source-map';

type SyntaxNode = ReturnType<typeof markdownLanguage.parser.parse>['topNode'];

export function replaceMarkdownSelection(
  source: string,
  { start, end }: MarkdownSelection,
  insert: string,
  splitBlock = false,
) {
  let closing = '';
  let opening = '';
  if (start < end || splitBlock) {
    const tree = markdownLanguage.parser.parse(source);
    const wrappers = (position: number, side: 1 | -1) => {
      const inline: { node: SyntaxNode; from: number; to: number }[] = [];
      for (
        let node: SyntaxNode | null = tree.resolveInner(position, side);
        node;
        node = node.parent
      ) {
        const mark =
          node.name === 'Link'
            ? 'LinkMark'
            : node.name === 'InlineCode'
              ? 'CodeMark'
              : node.name === 'Strikethrough'
                ? 'StrikethroughMark'
                : 'EmphasisMark';
        const [first, last] = node.getChildren(mark);
        if (first && last && first.to <= position && position <= last.from)
          inline.push({ node, from: first.to, to: last.from });
      }
      return inline;
    };
    if (splitBlock && start === end) {
      for (const { node, from, to } of wrappers(start, -1)) {
        if (start === to) start = end = node.to;
        else if (start === from) start = end = node.from;
        else {
          closing += source.slice(to, node.to);
          opening = source.slice(node.from, from) + opening;
        }
      }
      const position = start + closing.length + insert.length + opening.length;
      return {
        text: source.slice(0, start) + closing + insert + opening + source.slice(end),
        selection: { start: position, end: position },
      };
    }
    const left = wrappers(start, 1);
    const right = wrappers(end, -1);
    for (const { node, from, to } of left) {
      if (right.some((item) => item.node.from === node.from && item.node.to === node.to)) {
        if (!insert && start === from && end === to) {
          start = node.from;
          end = node.to;
        }
      } else if (end >= node.to) {
        if (!insert && start === from) start = node.from;
        else closing += source.slice(to, node.to);
      }
    }
    for (const { node, from, to } of right) {
      if (left.some((item) => item.node.from === node.from && item.node.to === node.to)) continue;
      if (start <= node.from) {
        if (end === to) end = node.to;
        else opening = source.slice(node.from, from) + opening;
      }
    }
  }
  const position = start + insert.length;
  return {
    text: source.slice(0, start) + insert + closing + opening + source.slice(end),
    selection: { start: position, end: position },
  };
}
