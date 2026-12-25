import { referencePage } from '../context/inspection/links';
import { passagePage } from '../context/inspection/passages';
import { skillGuide } from './skill-guide';
import { createHash } from 'node:crypto';
import { markdownOutline, markdownSection } from '../context/markdown-navigation';
import { encodedSize, excerpt, matchWindows } from '../context/text-navigation';

export interface SkillRequest {
  name?: string;
  view?: 'guide' | 'links' | 'passages';
  offset?: number;
  limit?: number;
  query?: string;
  outline?: boolean;
  section?: number;
  revision?: string;
}

export function skillPage(body: string, request: SkillRequest, window: number, authority = '') {
  const { offset, limit = 50, query, outline, section, revision } = request;
  const budget = Math.max(2048, Math.min(24576, Math.floor(window / 2)));
  if (outline && section !== undefined) throw new Error('Choose either outline or section.');
  if (section !== undefined && query) throw new Error('Omit query when reading a section.');
  const digest = createHash('sha256').update(authority).update(body).digest('hex').slice(0, 16);
  if (revision && digest !== revision)
    throw new Error('Skill changed. Read again without a revision or offset.');
  if (
    !request.view &&
    !revision &&
    !offset &&
    !outline &&
    !query &&
    !section &&
    Buffer.byteLength(body) <= budget
  )
    return { text: body };
  const header = { revision: digest, length: body.length };
  const available = budget - encodedSize(header) - 128;
  if (request.view) {
    if (outline || section !== undefined) throw new Error('Use view without outline or section.');
    const options = { offset: offset ?? 0, limit, budget: available, query };
    const render = { guide: skillGuide, links: referencePage, passages: passagePage }[request.view];
    const page = render(body, options);
    return {
      text: JSON.stringify({ ...header, view: request.view, ...page }),
      details: { truncated: 'nextOffset' in page, revision: digest },
    };
  }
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
