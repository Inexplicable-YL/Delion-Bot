import { objectNode } from '../assembly/schema-cost';
function truncate(value: string, n: number) {
  if (value.length <= n) return value;
  let end = Math.floor(n / 2);
  let start = value.length - end;
  if (/[\uD800-\uDBFF]/.test(value[end - 1] ?? '')) end--;
  if (/[\uDC00-\uDFFF]/.test(value[start] ?? '')) start++;
  return value.slice(0, end) + ' [omitted] ' + value.slice(start);
}
export function shortenPtcReturnValue(text: string, budget: number) {
  const limit = Math.max(0, Math.floor(budget));
  const size = Buffer.byteLength(text);
  if (size <= limit) return { text, report: { mode: 'none' as const } };
  const fallback = () => ({
    text: Buffer.from(text)
      .subarray(0, limit)
      .toString('utf8')
      .replace(/\uFFFD$/, ''),
    report: { mode: 'head' as const },
  });
  if (size > 16 * 1024 * 1024) return fallback();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return fallback();
  }
  for (const [width, count, depth] of [
    [2048, 256, 16],
    [512, 128, 12],
    [128, 32, 10],
    [64, 16, 8],
    [32, 8, 6],
    [16, 4, 4],
    [8, 2, 3],
  ] as const) {
    let nodes = 16000;
    function shape(item: unknown, level: number): unknown {
      if (--nodes < 0 || level > depth) return '[omitted]';
      if (typeof item === 'string') return truncate(item, width);
      if (Array.isArray(item)) {
        const values =
          item.length <= count
            ? item
            : [
                ...item.slice(0, count / 2),
                '[' + (item.length - count) + ' omitted]',
                ...item.slice(-count / 2),
              ];
        return values.map((v) => shape(v, level + 1));
      }
      if (objectNode(item)) {
        const keys = Object.keys(item);
        const fields =
          keys.length <= count ? keys : [...keys.slice(0, count / 2), ...keys.slice(-count / 2)];
        return Object.fromEntries(fields.map((k) => [k, shape(item[k], level + 1)]));
      }
      return item;
    }
    const preview = JSON.stringify(shape(data, 0));
    if (Buffer.byteLength(preview) <= limit)
      return { text: preview, report: { mode: 'structured' as const } };
  }
  return fallback();
}
