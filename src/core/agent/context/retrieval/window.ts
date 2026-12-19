import { createHash } from 'node:crypto';
import { z } from 'zod';
import { encodedSize } from '../text-navigation';
import { rankedPage } from './passages';
import { rankDocuments, type SearchDocument } from './ranking';

const cursorBody = z.object({
  search: z.string(),
  start: z.string(),
  after: z.string().optional(),
});

type Cursor = z.infer<typeof cursorBody>;

function decodeCursor(value: string, search: string) {
  const invalid = new Error(
    'Search cursor is invalid. Repeat the original query and filters or restart without before.',
  );
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(value, 'base64url').toString());
  } catch {
    throw invalid;
  }
  const parsed = cursorBody.safeParse(data);
  if (!parsed.success || parsed.data.search !== search) throw invalid;
  return parsed.data;
}

function encodeCursor(cursor: Cursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function searchId(query: string, scope: unknown) {
  return createHash('sha256')
    .update(JSON.stringify([query, scope]))
    .digest('hex')
    .slice(0, 16);
}

function scanWindow<T>(
  source: Iterable<SearchDocument<T>>,
  identity: (value: T) => string,
  start?: string,
) {
  let found = start === undefined;
  const documents: SearchDocument<T>[] = [];
  let size = 0;
  let older: string | undefined;
  for (const item of source) {
    if (!found) {
      if (identity(item.value) !== start) continue;
      found = true;
    }
    if (documents.length >= 1024 || (documents.length && size + item.text.length > 1_048_576)) {
      older = identity(item.value);
      break;
    }
    documents.push(item);
    size += item.text.length;
  }
  if (!found) throw new Error('The selected history window is unavailable. Restart the search.');
  return { documents, older };
}

interface Group<T> {
  first: T;
  count: number;
}

function* distinctDocuments<T>(
  documents: readonly SearchDocument<T>[],
  category: (value: T) => string,
) {
  const seen = new Map<string, SearchDocument<Group<T>>>();
  for (const document of documents) {
    const digest = createHash('sha256')
      .update(category(document.value))
      .update('\0')
      .update(document.text)
      .digest('hex');
    const previous = seen.get(digest);
    if (previous && previous.text === document.text) {
      previous.value.count++;
      continue;
    }
    seen.set(digest, { ...document, value: { first: document.value, count: 1 } });
  }
  yield* [...seen.values()].reverse();
}

interface SearchOptions<T> {
  source: Iterable<SearchDocument<T>>;
  query: string;
  scope: unknown;
  before?: string;
  limit: number;
  budget: number;
  identity: (value: T) => string;
  category: (value: T) => string;
  metadata: (value: T) => object;
}

export function rankedWindow<T>(options: SearchOptions<T>) {
  const { source, identity, metadata, category, query, scope, before, limit, budget } = options;
  const search = searchId(query, scope);
  const cursor = before ? decodeCursor(before, search) : undefined;
  const { documents, older } = scanWindow(source, identity, cursor?.start);
  if (!documents.length) return { results: [], total: 0, scanned: 0, before: undefined };
  const start = identity(documents[0]!.value);
  const matches = rankDocuments(distinctDocuments(documents, category), query);
  const header = {
    scanned: documents.length,
    ...(older && { olderAvailable: true }),
    ranking:
      'Ranked within this window, identical texts grouped by source. Use before to continue through matches and older windows.',
  };
  const cursorBytes = matches.reduce(
    (max, match) =>
      Math.max(
        max,
        encodedSize(encodeCursor({ search, start, after: identity(match.value.first) })),
      ),
    older ? encodedSize(encodeCursor({ search, start: older })) : 0,
  );
  const page = rankedPage(
    matches,
    cursor?.after,
    limit,
    budget - encodedSize(header) - cursorBytes,
    (item) => identity(item.first),
    (item) => ({ ...metadata(item.first), ...(item.count > 1 && { occurrences: item.count }) }),
  );
  const next = page.before
    ? encodeCursor({ search, start, after: page.before })
    : older
      ? encodeCursor({ search, start: older })
      : undefined;
  return { ...header, results: page.results, total: page.total, ...(next && { before: next }) };
}
