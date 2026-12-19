import { markdownHeadings, markdownLines } from '../markdown-navigation';
import { shortLabel } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

interface Link {
  start: number;
  end: number;
  target: string;
  kind: 'link' | 'image' | 'definition' | 'autolink' | 'path';
  label?: string;
}

function inlineDestination(body: string, open: number) {
  let start = open + 1;
  while (body[start] === ' ' || body[start] === '\t') start++;
  const bracketed = body[start] === '<';
  if (bracketed) start++;
  let index = start;
  let depth = 0;
  for (; index < body.length && index - start <= 2048; index++) {
    const char = body[index]!;
    if (char === '\\') {
      index++;
      continue;
    }
    if (bracketed) {
      if (char === '>') break;
    } else if (char === '(') depth++;
    else if (char === ')') {
      if (!depth) break;
      depth--;
    } else if (/\s/.test(char)) break;
  }
  if (depth || index === start || index === body.length || index - start > 2048) return;
  const target = body.slice(start, index);
  if (bracketed) index++;
  const trailer = /^[ \t]*(?:(?:"[^"]{0,512}"|'[^']{0,512}')[ \t]*)?\)/.exec(
    body.slice(index, index + 520),
  );
  if (!trailer) return;
  return { target, end: index + trailer[0].length };
}

function* inlineLinks(body: string): Generator<Link> {
  const definition = /^ {0,3}\[([^\]]{1,256})\]:\s*(?:<([^>]+)>|(\S+))/.exec(body);
  if (definition) {
    yield {
      start: 0,
      end: definition[0].length,
      label: definition[1],
      target: definition[2] ?? definition[3]!,
      kind: 'definition',
    };
    return;
  }
  const tokens =
    /!?\[([^\]\n]{0,512})\]\(|<((?:https?:\/\/|mailto:)[^\s<>]+)>|\x60([^\x60\n]{1,512})\x60/g;
  for (const token of body.matchAll(tokens)) {
    const start = token.index;
    if (start && body[start - 1] === '\\') continue;
    const end = start + token[0].length;
    if (token[2]) {
      yield { start, end, target: token[2], kind: 'autolink' };
      continue;
    }
    if (token[3]) {
      const path = token[3];
      if (/^(?:\.{0,2}\/|[\w.-]+\/)[^\s<>]+$/.test(path))
        yield { start, end, target: path, kind: 'path' };
      continue;
    }
    const destination = inlineDestination(body, end - 1);
    if (!destination) continue;
    yield {
      start,
      ...destination,
      label: token[1],
      kind: token[0].startsWith('!') ? 'image' : 'link',
    };
  }
}

function* referenceRows(text: string, options: PageOptions) {
  const headings = markdownHeadings(text);
  let heading = -1;
  for (const line of markdownLines(text)) {
    const { body } = line;
    if (line.end <= options.offset || /^(    |\t)/.test(body)) continue;
    while (heading + 1 < headings.length && headings[heading + 1]!.offset <= line.start) heading++;
    for (const link of inlineLinks(body)) {
      const position = line.start + link.start;
      if (position < options.offset || !includesQuery(options.query, link.target, link.label ?? ''))
        continue;
      const target = shortLabel(link.target, 448);
      const section = headings[heading];
      yield {
        position,
        value: {
          line: line.number,
          offset: position,
          ...(section && { section: section.line }),
          kind: link.kind,
          ...(link.label && { label: shortLabel(link.label, 160) }),
          target,
          ...(target !== link.target && { shortened: true }),
        },
      };
    }
  }
}

export function referencePage(text: string, options: PageOptions) {
  return {
    ...collectPage(referenceRows(text, options), { ...options, budget: options.budget - 96 }),
    hint: 'Markdown hints only. Targets were not opened or verified.',
  };
}
