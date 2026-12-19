import { markdownHeadings } from '../context/markdown-navigation';
import { rankDocuments } from '../context/retrieval/ranking';
import { shortLabel, sourceLines } from '../context/text-navigation';
import { collectPage, type PageOptions } from '../context/inspection/page';

type Heading = ReturnType<typeof markdownHeadings>[number];
interface Topic {
  heading: Heading;
  body: string;
  breadcrumb: string[];
  children: number;
}

function topics(text: string, headings: readonly Heading[]) {
  const rows: Topic[] = [];
  const parents = new Map<number, Topic>();
  for (const [index, heading] of headings.entries()) {
    const next = headings[index + 1];
    const parent = heading.parent ? parents.get(heading.parent) : undefined;
    if (parent) parent.children++;
    const trail = parent ? [...parent.breadcrumb, parent.heading.title] : [];
    const topic = {
      heading,
      breadcrumb: trail,
      body: text.slice(heading.offset, next?.offset ?? text.length),
      children: 0,
    };
    rows.push(topic);
    parents.set(heading.line, topic);
  }
  return rows;
}

function describe(topic: Topic) {
  const { heading, breadcrumb, children, body } = topic;
  let first: string | undefined;
  let examples = 0;
  let items = 0;
  let marker: string | undefined;
  for (const line of sourceLines(body)) {
    if (line.number === 1) continue;
    const trimmed = line.body.trim();
    if (!trimmed) continue;
    if (marker) {
      if (trimmed.startsWith(marker) && /^(?:\x60+|~+)$/.test(trimmed)) marker = undefined;
      continue;
    }
    const opening = /^(\x60{3,}|~{3,})/.exec(trimmed);
    if (opening) {
      marker = opening[1];
      examples++;
      continue;
    }
    if (/^[-*+]\s|^\d+[.)]\s/.test(trimmed)) items++;
    if (!first && !/^(?:=+|-+)$|^<!--/.test(trimmed)) first = trimmed;
  }
  return {
    section: heading.line,
    title: shortLabel(heading.title, 160),
    ...(breadcrumb.length && { under: breadcrumb.slice(-2).map((item) => shortLabel(item, 96)) }),
    offset: heading.offset,
    end: heading.end,
    bytes: Buffer.byteLength(body),
    ...(children && { children }),
    ...(examples && { examples }),
    ...(items && { items }),
    ...(first && { preview: shortLabel(first, 224) }),
  };
}

export function skillGuide(body: string, options: PageOptions) {
  const headings = markdownHeadings(body);
  const all = topics(body, headings);
  const ordered = options.query
    ? rankDocuments(
        all.map((topic) => ({
          value: topic,
          text: topic.body,
          weight: topic.heading.title.toLowerCase().includes(options.query!.toLowerCase()) ? 2 : 1,
        })),
        options.query,
      ).map((item) => item.value)
    : all;
  function* rows() {
    for (let position = options.offset; position < ordered.length; position++) {
      yield { position, value: describe(ordered[position]!) };
    }
  }
  const preambleEnd = headings[0]?.offset ?? body.length;
  return {
    ...collectPage(rows(), { ...options, budget: options.budget - 256 }),
    sections: all.length,
    matched: ordered.length,
    ...(preambleEnd && { preambleEnd }),
    hint: 'Read applicable instructions including the preamble. Section bytes exclude subsections. Use section with revision for the full subtree.',
  };
}
