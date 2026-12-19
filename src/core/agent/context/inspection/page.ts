import { encodedSize } from '../text-navigation';
export interface PageOptions {
  offset: number;
  limit: number;
  budget: number;
  query?: string;
}

export interface Located<T> {
  position: number;
  value: T;
}

export function collectPage<T>(
  values: Iterable<Located<T>>,
  { offset, limit, budget }: PageOptions,
) {
  const rows: T[] = [];
  let remaining = budget - 96;
  for (const { position, value } of values) {
    if (position < offset) continue;
    const cost = encodedSize(value) + 1;
    if (rows.length === limit || cost > remaining) {
      if (!rows.length)
        throw new Error('This row exceeds the view budget. Read raw text from offset instead.');
      return { rows, nextOffset: position };
    }
    remaining -= cost;
    rows.push(value);
  }
  return { rows };
}

export function includesQuery(query: string | undefined, ...fields: string[]) {
  if (!query) return true;
  const key = query.normalize('NFKC').toLowerCase();
  return fields.some((field) => field.normalize('NFKC').toLowerCase().includes(key));
}
