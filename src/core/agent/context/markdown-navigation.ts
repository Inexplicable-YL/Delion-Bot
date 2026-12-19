import { encodedSize, excerpt, shortLabel, sourceLines, type TextLine } from './text-navigation';

interface Heading {
  level: number;
  line: number;
  offset: number;
  end: number;
  title: string;
  parent?: number;
}

function scanHeading(line: TextLine, previous?: TextLine) {
  const atx = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)/.exec(line.body);
  if (atx)
    return {
      level: atx[1]!.length,
      title: atx[2]!
        .trim()
        .replace(/(?:^|[ \t]+)#+$/, '')
        .trim(),
      start: line,
    };
  if (!previous || !previous.body.trim() || /^(?: {4}|\t)/.test(previous.body)) return;
  const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(line.body);
  if (underline)
    return {
      level: underline[1]![0] === '=' ? 1 : 2,
      title: previous.body.trim(),
      start: previous,
    };
}

export function* markdownLines(text: string) {
  let fence: string | undefined;
  let frontmatter = false;
  let comment = false;
  for (const line of sourceLines(text)) {
    const body = line.body;
    if (line.number === 1 && body.trim() === '---') {
      frontmatter = true;
      continue;
    }
    if (frontmatter) {
      if (/^(?:---|\.\.\.)\s*$/.test(body)) frontmatter = false;
      continue;
    }
    if (fence) {
      const closing = /^ {0,3}([~\x60]+)[ \t]*$/.exec(body)?.[1];
      if (closing && closing.startsWith(fence) && closing.split('').every((c) => c === fence![0]))
        fence = undefined;
      continue;
    }
    if (comment || /^ {0,3}<!--/.test(body)) {
      comment = !body.includes('-->');
      continue;
    }
    const open = /^ {0,3}(\x60{3,}|~{3,})/.exec(body);
    if (open) {
      fence = open[1];
      continue;
    }
    yield line;
  }
}
export function markdownHeadings(text: string) {
  const headings: Heading[] = [];
  const path: Heading[] = [];
  let previous: TextLine | undefined;
  for (const line of markdownLines(text)) {
    const found = scanHeading(line, previous?.end === line.start ? previous : undefined);
    if (!found) {
      previous = line;
      continue;
    }
    previous = undefined;
    const { level, title, start } = found;
    while (path.length && path.at(-1)!.level >= level) path.pop()!.end = start.start;
    const parent = path.at(-1);
    const heading = {
      line: start.number,
      level,
      title,
      offset: start.start,
      end: text.length,
      ...(parent && { parent: parent.line }),
    };
    path.push(heading);
    headings.push(heading);
  }
  return headings;
}

export function markdownOutline(
  text: string,
  offset: number,
  limit: number,
  budget: number,
  query?: string,
) {
  const terms = query?.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  const headings = markdownHeadings(text);
  const entries = [];
  let remaining = budget - 128;
  let nextOffset: number | undefined;
  for (const heading of headings) {
    if (heading.offset < offset) continue;
    if (terms?.length) {
      const label = heading.title.normalize('NFKC').toLowerCase();
      if (!terms.every((term) => label.includes(term))) continue;
    }
    const row = { ...heading, title: shortLabel(heading.title, Math.min(384, budget - 300)) };
    const cost = encodedSize(row) + 1;
    if (entries.length >= limit || cost > remaining) {
      nextOffset = heading.offset;
      break;
    }
    entries.push(row);
    remaining -= cost;
  }
  return {
    headings: entries,
    totalHeadings: headings.length,
    ...(headings[0]?.offset && { preambleEnd: headings[0].offset }),
    ...(nextOffset !== undefined && { nextOffset }),
  };
}

export function markdownSection(
  text: string,
  line: number,
  offset: number | undefined,
  budget: number,
) {
  const headings = markdownHeadings(text);
  const section = headings.find((item) => item.line === line);
  if (!section) throw new Error('Section must be a heading line from the outline.');
  const start = offset ?? section.offset;
  if (start < section.offset || start >= section.end)
    throw new Error('Offset is outside this section. Omit offset to read from its start.');
  return {
    headingLine: line,
    end: section.end,
    ...excerpt(text, start, section.end, budget - 96),
  };
}
