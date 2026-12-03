import { diffWordsWithSpace, parsePatch } from 'diff';
import { renderMarkdownPreview } from '../../../document/view';

export function renderMarkdownDiff(
  before: string | null,
  after: string | null,
  patch: string,
  options?: {
    mapSourceSide?: 0 | 1;
    editable?: boolean;
    resolveImage?: (src: string) => string;
  },
) {
  const changes = [new Map<number, number>(), new Map<number, number>()] as const;
  const ranges = new Map<number, { before: [number, number]; after: [number, number] }>();
  const offsets = [{ line: 0, offset: 0 }];
  const recordOffset = (oldLine: number, newLine: number) => {
    const offset = oldLine - newLine;
    if (offsets.at(-1)?.offset !== offset) offsets.push({ line: newLine, offset });
  };
  let group = 0;
  for (const file of parsePatch(patch)) {
    for (const hunk of file.hunks) {
      let oldLine = hunk.oldStart - 1;
      let newLine = hunk.newStart - 1;
      for (const line of hunk.lines) {
        switch (line[0]) {
          case ' ':
            recordOffset(oldLine, newLine);
            oldLine++;
            newLine++;
            group++;
            break;
          case '-':
          case '+': {
            const range = ranges.get(group) ?? {
              before: [oldLine, oldLine],
              after: [newLine, newLine],
            };
            if (line[0] === '-') {
              changes[0].set(oldLine++, group);
              range.before[1] = oldLine;
            } else {
              changes[1].set(newLine++, group);
              range.after[1] = newLine;
            }
            ranges.set(group, range);
            break;
          }
        }
      }
      recordOffset(oldLine, newLine);
      group++;
    }
  }

  const panes = ([before, after] as const).map((source, side) => {
    const pane = document.createElement('div');
    pane.append(
      renderMarkdownPreview(source ?? '', {
        mapSource: side === options?.mapSourceSide,
        editableTasks: options?.editable && side === 1,
        resolveImage: side === 1 ? options?.resolveImage : undefined,
        attributes: ['data-markdown-change', 'data-markdown-anchor'],
        decorate: (tokens) => {
          let offsetIndex = 0;
          for (const [index, token] of tokens.entries()) {
            if (!token.map || token.hidden || token.type === 'inline') continue;
            const next = tokens[index + 1];
            if (
              token.type !== 'tr_open' &&
              token.nesting === 1 &&
              next?.nesting === 1 &&
              !next.hidden
            )
              continue;
            const [start, end] = next?.hidden && next.map ? next.map : token.map;
            while (
              side === 1 &&
              offsetIndex + 1 < offsets.length &&
              offsets[offsetIndex + 1]!.line <= start
            )
              offsetIndex++;
            const anchor = changes[side]!.has(start) ? null : start + offsets[offsetIndex]!.offset;
            const groups = new Set<number>();
            for (let line = start; line < end; line++) {
              const change = changes[side]?.get(line);
              if (change !== undefined) groups.add(change);
            }
            if (anchor === null && !groups.size) continue;
            const ids = [...groups].join(' ');
            if (token.type === 'html_block') {
              const attrs =
                (anchor === null ? '' : ` data-markdown-anchor="${anchor}"`) +
                (ids ? ` data-markdown-change="${ids}"` : '');
              token.content = token.content.replace(/^(\s*<[a-z][\w-]*)(?=[\s/>])/i, `$1${attrs}`);
            } else {
              if (anchor !== null) token.attrSet('data-markdown-anchor', String(anchor));
              if (ids) token.attrSet('data-markdown-change', ids);
            }
          }
        },
      }),
    );
    for (const code of pane.querySelectorAll(
      'pre > code[data-markdown-change], pre > code[data-markdown-anchor]',
    )) {
      for (const attr of ['data-markdown-change', 'data-markdown-anchor']) {
        const value = code.getAttribute(attr);
        if (value === null) continue;
        code.parentElement?.setAttribute(attr, value);
        code.removeAttribute(attr);
      }
    }
    return pane;
  });

  const blocksByGroup = panes.map((pane) => {
    const result = new Map<string, Element[]>();
    for (const block of pane.querySelectorAll('[data-markdown-change]')) {
      const ids = block.getAttribute('data-markdown-change') ?? '';
      if (ids.includes(' ')) continue;
      const blocks = result.get(ids) ?? [];
      blocks.push(block);
      result.set(ids, blocks);
    }
    return result;
  });
  for (const [id, original] of blocksByGroup[0]!) {
    const modified = blocksByGroup[1]?.get(id);
    if (!modified || original.length !== modified.length) continue;
    for (const [index, left] of original.entries()) {
      const right = modified[index]!;
      if (
        left.tagName !== right.tagName ||
        left.querySelector('math') ||
        right.querySelector('math')
      )
        continue;
      const parts = diffWordsWithSpace(left.textContent, right.textContent, { timeout: 10 });
      if (!parts) continue;
      for (const [side, block] of [left, right].entries()) {
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        const segments = parts.filter((part) => (side === 0 ? !part.added : !part.removed));
        let segmentIndex = 0;
        let consumed = 0;
        const nodes: Text[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
        for (const node of nodes) {
          const replacement = document.createDocumentFragment();
          let offset = 0;
          while (offset < node.length) {
            const part = segments[segmentIndex]!;
            const count = Math.min(node.length - offset, part.value.length - consumed);
            const text = node.data.slice(offset, offset + count);
            if (part.added || part.removed) {
              const mark = document.createElement('mark');
              mark.dataset.markdownWord = '';
              mark.textContent = text;
              replacement.append(mark);
            } else {
              replacement.append(text);
            }
            offset += count;
            consumed += count;
            if (consumed === part.value.length) {
              segmentIndex++;
              consumed = 0;
            }
          }
          node.replaceWith(replacement);
        }
      }
    }
  }

  return { html: panes.map((pane) => pane.innerHTML), ranges };
}
