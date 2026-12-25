import { encodedSize } from '../text-navigation';

export const contextViews = [
  'overview',
  'snapshot',
  'stages',
  'forecast',
  'integrity',
  'reductions',
  'cache',
  'attempts',
  'audit',
  'trace',
  'tools',
  'declarations',
  'sections',
  'runtime',
  'reminders',
  'budget',
  'cost',
  'calibration',
  'requests',
  'compaction',
  'messages',
  'turns',
  'media',
] as const;
export type ContextView = (typeof contextViews)[number];
export interface ContextQuery {
  context: ContextView;
  offset?: number;
  limit?: number;
  tool?: string;
}

const guidance: Record<ContextView, string> = {
  overview:
    'Estimates before this result. Reported usage includes the response through the last compatible measurement. Shares use local estimates.',
  snapshot:
    'Combined context health summary for this request: estimated usage, forecast, integrity, sections, reminders, budget, cache, cost, calibration, requests, and compaction. Contents are omitted.',
  cache:
    'Successful requests with reported usage, newest first. Read counts are provider observations. Deltas restart across model changes, missing measurements or checkpoints.',
  attempts:
    'Latest 256 model attempts in this session, newest first. Failure rate excludes cancelled and steered attempts. Chain IDs group physical sends. Costs overlap across categories. Summary requests include precomputation.',
  audit:
    'Completed tool calls in this session, newest first. Call IDs are local to this report. Child calls refer to their parent program.',
  trace:
    'Stored timeline of requests, tools, approvals, compaction, context budget, hooks and session checks, newest first. IDs are local to this report. Parent links a tool to its request and an approval to its tool. Contents are omitted.',
  reductions:
    'Estimated calls and outputs before and after projection. Excludes replacement notes, reasoning and declarations. Use stages for the full prompt.',
  stages:
    'Sequential local estimates. Positive savings reduce the next prompt. Stored history is unchanged.',
  forecast:
    'Reported prompt, output, cache read and context growth per completed request, newest first. Growth compares context within the current compaction segment. Risk reflects remaining requests and turns before the compaction threshold.',
  integrity:
    'Structural checks of the current projection. Rows report unpaired or duplicate tool calls, mismatched tool names, signed blocks from another model and messages over image limits.',
  tools:
    'Projected tool outputs, largest first. Use ref to inspect saved text. Issues include incomplete results.',
  declarations:
    'Approximate cost of current tool definitions, largest first. Separate from calls and results.',
  sections:
    'Current system prompt and runtime context sections, largest first. Costs are local estimates and contents are omitted.',
  runtime:
    'Runtime context updates in history, newest first. Rows list changed section names, bytes, tokens and pressure without exposing section contents.',
  reminders:
    'Hidden context, reminder and update messages from session history, newest first. Use messages for projected costs.',
  budget:
    'Runtime pressure updates, reported request prompt sizes and growth forecast, newest first. Prompt totals include cached input.',
  cost: 'Reported request token costs across the session branch, including summaries, newest first. Rows use provider-billed cost when available, otherwise catalog rates for the current model. Cache savings compare cache reads with uncached input pricing.',
  calibration:
    'Local estimate bias against reported provider prompt usage and cached tool definition counts, per provider and model. Adjustments apply only after enough samples.',
  requests:
    'Recent provider requests in this live session, newest first. Compares structural prefixes, tool names, system block changes, message metadata and response summaries without message text.',
  compaction:
    'Stored compaction checkpoints and live compaction attempts, newest first. Audits summary quality, token totals, retained entries, file lists and segments without including summary text.',
  messages:
    'Largest estimated messages. Positions are zero-based in the current projection. Use ref to retrieve saved text.',
  turns:
    'Projected user turns in chronological order. Turn zero covers state preceding the first visible user request.',
  media:
    'Visible images. Positions count messages and blocks from zero. Image costs depend on the provider.',
};

export function reportPage(
  query: ContextQuery,
  window: number,
  summary: object,
  rows?: readonly object[],
) {
  const { context, offset = 0, limit = 12 } = query;
  if (
    query.tool &&
    context !== 'reductions' &&
    context !== 'tools' &&
    context !== 'declarations' &&
    context !== 'media' &&
    context !== 'messages'
  )
    throw new Error('Filter reductions, tools, declarations, messages or media by tool.');
  if (!rows && (query.offset !== undefined || query.limit !== undefined))
    throw new Error('Use overview without pagination.');
  const header = { context, hint: guidance[context], ...summary };
  const page: object[] = [];
  if (rows) {
    const budget = Math.min(12288, Math.max(2048, Math.floor(window / 3)));
    let remaining = budget - encodedSize(header) - 128;
    for (let i = offset; i < rows.length && page.length < limit; i++) {
      const row = rows[i]!;
      const cost = encodedSize(row) + 1;
      if (cost > remaining) {
        if (!page.length) throw new Error('Context row exceeds the page budget.');
        break;
      }
      remaining -= cost;
      page.push(row);
    }
  }
  const next = offset + page.length;
  const more = rows && next < rows.length;
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          ...header,
          ...(rows && { total: rows.length, offset, items: page }),
          ...(more && { nextOffset: next }),
        }),
      },
    ],
    details: { indexPage: true, ...(more && { truncated: true }) },
  };
}
export type ContextInspector = (query: ContextQuery) => Promise<ReturnType<typeof reportPage>>;
