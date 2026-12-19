import { createHash } from 'node:crypto';
import { markdownOutline, markdownSection } from '../context/markdown-navigation';
import { encodedSize, excerpt, matchWindows } from '../context/text-navigation';

export interface SkillRequest {
  name?: string;
  offset?: number;
  limit?: number;
  query?: string;
  outline?: boolean;
  section?: number;
  revision?: string;
}

export function skillPage(body: string, request: SkillRequest, window: number) {
  const { offset, limit = 50, query, outline, section, revision } = request;
  const budget = Math.max(2048, Math.min(24576, Math.floor(window / 2)));
  if (outline && section !== undefined) throw new Error('Choose either outline or section.');
  if (section !== undefined && query) throw new Error('Omit query when reading a section.');
  const digest = createHash('sha256').update(body).digest('hex').slice(0, 16);
  if (revision && digest !== revision)
    throw new Error('Skill changed. Read again without a revision or offset.');
  if (!revision && !offset && !outline && !query && !section && Buffer.byteLength(body) <= budget)
    return { text: body };
  const header = { revision: digest, length: body.length };
  const available = budget - encodedSize(header) - 128;
  const page = outline
    ? markdownOutline(body, offset ?? 0, limit, available, query)
    : section !== undefined
      ? markdownSection(body, section, offset, available)
      : query
        ? matchWindows(body, query, offset ?? 0, limit, available)
        : excerpt(body, offset ?? 0, body.length, available);
  const truncated = 'nextOffset' in page;
  return {
    text: JSON.stringify({
      ...header,
      ...page,
      ...(!outline &&
        !query &&
        !section &&
        truncated && {
          hint: 'Continue with revision and nextOffset as offset. Use outline for headings.',
        }),
    }),
    details: { truncated, revision: digest },
  };
}
