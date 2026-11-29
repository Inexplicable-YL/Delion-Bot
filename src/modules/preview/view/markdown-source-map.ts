import { diffChars } from 'diff';

export type MarkdownSelection = { start: number; end: number };

const generated = '.markdown-alert-title, math, svg, .markdown-mermaid-diagram';

export function markdownSourceMap(article: HTMLElement, source: string) {
  const lines = [
    0,
    ...Array.from(source.matchAll(/\r\n|[\r\n]/g), (match) => match.index! + match[0].length),
  ];
  const blocks = new Map<Element, Text[]>();
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    const block = parent?.closest('[data-markdown-source]');
    if (!block || parent?.closest(generated)) continue;
    const nodes = blocks.get(block) ?? [];
    nodes.push(node as Text);
    blocks.set(block, nodes);
  }

  const textNodes = new Map<Node, (MarkdownSelection | undefined)[]>();
  for (const [block, nodes] of blocks) {
    const [first, last] = (block.getAttribute('data-markdown-source') ?? '').split(':').map(Number);
    const start = lines[first!];
    if (start === undefined) continue;
    const raw = source.slice(start, lines[last!] ?? source.length);
    const rendered = nodes.map((node) => node.data).join('');
    const original: MarkdownSelection[] = [];
    let normalized = '';
    for (const match of raw.matchAll(
      /<!--[\s\S]*?-->|<\/?[a-z][\w-]*(?:\s[^>]*?|\s*\/)?\s*>|&(?:#[xX]?[\da-f]+|[a-z][\w]+);|\\[!-/:-@[-`{-~]|\r\n|[\s\S]/gi,
    )) {
      const value = match[0];
      if (value.startsWith('<') && value.endsWith('>') && !rendered.includes(value)) continue;
      const from = start + match.index!;
      let decoded = value;
      if (value.startsWith('&') && value.length > 1) {
        const entity = document.createElement('textarea');
        entity.innerHTML = value;
        decoded = entity.value;
      } else if (value.startsWith('\\') && value.length > 1) {
        decoded = value.slice(1);
      } else if (value === '\r\n') {
        decoded = '\n';
      }
      normalized += decoded;
      for (let index = 0; index < decoded.length; index++) {
        original.push(
          value === decoded
            ? { start: from + index, end: from + index + 1 }
            : { start: from, end: from + value.length },
        );
      }
    }
    const spans: (MarkdownSelection | undefined)[] = [];
    let cursor = 0;
    for (const part of diffChars(normalized, rendered, { timeout: 20 }) ?? []) {
      const length = part.value.length;
      if (part.added) {
        for (let index = 0; index < length; index++) spans.push(undefined);
      } else {
        if (!part.removed)
          for (let index = 0; index < length; index++) spans.push(original[cursor + index]);
        cursor += length;
      }
    }
    let index = 0;
    for (const node of nodes) {
      textNodes.set(node, spans.slice(index, index + node.length));
      index += node.length;
    }
  }

  const sourcePoint = (node: Node, offset: number, end: boolean) => {
    const placeholder = (node instanceof Element ? node : node.parentElement)?.closest(
      '[data-markdown-caret]',
    );
    if (placeholder) return Number(placeholder.getAttribute('data-markdown-caret'));
    const spans = textNodes.get(node);
    if (spans) {
      return end
        ? (spans[offset - 1]?.end ?? spans[offset]?.start)
        : (spans[offset]?.start ?? spans[offset - 1]?.end);
    }
    if (node.nodeType === Node.TEXT_NODE || !article.contains(node)) return undefined;
    const point = document.createRange();
    point.setStart(node, offset);
    point.collapse(true);
    let previous: number | undefined;
    for (const [text, mapped] of textNodes) {
      if (point.comparePoint(text, 0) >= 0) {
        return end
          ? (previous ?? mapped.find(Boolean)?.start)
          : (mapped.find(Boolean)?.start ?? previous);
      }
      previous = mapped.findLast(Boolean)?.end ?? previous;
    }
    return previous ?? (textNodes.size === 0 && !source.trim() ? 0 : undefined);
  };

  return {
    selection(range: AbstractRange): MarkdownSelection | undefined {
      const start = sourcePoint(range.startContainer, range.startOffset, false);
      const end = range.collapsed ? start : sourcePoint(range.endContainer, range.endOffset, true);
      if (start !== undefined && end !== undefined && end >= start) return { start, end };
    },
    position(selection: MarkdownSelection) {
      const range = this.range(selection);
      document
        .getSelection()
        ?.setBaseAndExtent(
          range.startContainer,
          range.startOffset,
          range.endContainer,
          range.endOffset,
        );
    },
    range(selection: MarkdownSelection): Range {
      const domPoint = (offset: number, end: boolean): [Node, number] => {
        let nearest: [Node, number] = [article, 0];
        let distance = Infinity;
        for (const [node, spans] of textNodes) {
          for (const [index, span] of spans.entries()) {
            if (!span) continue;
            const points = end
              ? [
                  [span.end, index + 1],
                  [span.start, index],
                ]
              : [
                  [span.start, index],
                  [span.end, index + 1],
                ];
            for (const [sourceOffset, domOffset] of points as [number, number][]) {
              const delta = Math.abs(offset - sourceOffset);
              if (delta < distance) {
                nearest = [node, domOffset];
                distance = delta;
              }
              if (delta === 0 && (end ? domOffset === index + 1 : domOffset === index))
                return [node, domOffset];
            }
          }
        }
        if (selection.start === selection.end && distance > 0) {
          const empty = Array.from(
            article.querySelectorAll<HTMLElement>('[data-markdown-source]'),
          ).find((block) => {
            if (block.textContent.trim() || block.matches(generated)) return false;
            const [first, last] = (block.dataset.markdownSource ?? '').split(':').map(Number);
            return (
              (lines[first!] ?? Infinity) <= offset && offset <= (lines[last!] ?? source.length)
            );
          });
          if (empty) {
            empty.dataset.markdownCaret = String(offset);
            if (!empty.firstChild) empty.append(document.createElement('br'));
            return [empty, 0];
          }
        }
        if (
          selection.start === selection.end &&
          distance > 0 &&
          /^\s*$/.test(
            source.slice(
              source.lastIndexOf('\n', offset - 1) + 1,
              source.indexOf('\n', offset) === -1 ? source.length : source.indexOf('\n', offset),
            ),
          )
        ) {
          const caret = document.createElement('p');
          caret.dataset.markdownCaret = String(offset);
          caret.append(document.createElement('br'));
          const next = Array.from(article.children).find((block) => {
            const first = Number(block.getAttribute('data-markdown-source')?.split(':')[0]);
            return (lines[first] ?? -1) > offset;
          });
          article.insertBefore(caret, next ?? null);
          return [caret, 0];
        }
        return nearest;
      };
      const [start, startOffset] = domPoint(selection.start, false);
      const [end, endOffset] =
        selection.start === selection.end
          ? ([start, startOffset] as const)
          : domPoint(selection.end, true);
      const range = document.createRange();
      range.setStart(start, startOffset);
      range.setEnd(end, endOffset);
      return range;
    },
  };
}
