import { leadingBytes } from './preview-text';
import { PreviewTree } from './preview-tree';
const maxParseBytes = 16 * 1024 * 1024;
function parsePreview(text: string) {
  const value: unknown = JSON.parse(text, (_name, item: unknown, context?: { source?: string }) => {
    if (
      typeof item === 'number' &&
      (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))
    ) {
      if (!context?.source) throw new RangeError('Unsupported numeric precision');
      return context.source;
    }
    return item;
  });
  return value;
}
export function shortenPtcReturnValue(text: string, budget: number) {
  const size = Buffer.byteLength(text);
  const limit = Number.isNaN(budget) ? 0 : Math.max(0, Math.floor(budget));
  if (size <= limit) return { text, report: { mode: 'none' as const } };
  const fallback = () => ({ text: leadingBytes(text, limit), report: { mode: 'head' as const } });
  if (limit < 16 || size > maxParseBytes || !/^\s*[[{]/.test(text)) return fallback();
  try {
    const data = parsePreview(text);
    const preview = new PreviewTree().render(data, limit);
    if (preview && preview.bytes <= limit)
      return { text: preview.text, report: { mode: 'structured' as const } };
  } catch {
    return fallback();
  }
  return fallback();
}
