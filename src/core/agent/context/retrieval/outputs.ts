import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { resultIssues } from '../result-issues';
import type { SearchDocument } from './ranking';
import { rankedWindow } from './window';
import { shortLabel } from '../text-navigation';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
type SavedOutput = { message: Result; id: string };
interface Options {
  tool?: string;
  query?: string;
  issuesOnly?: boolean;
  limit?: number;
  before?: string;
}

function* searchable(
  entries: Iterable<SavedOutput>,
  options: Options,
): Generator<SearchDocument<SavedOutput>> {
  for (const value of entries) {
    const { message } = value;
    if (options.tool && message.toolName !== options.tool) continue;
    if (options.issuesOnly && !resultIssues(message)) continue;
    const text = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    if (!text) continue;
    yield { value, text };
  }
}

export function rankedOutputs(entries: Iterable<SavedOutput>, options: Options, window: number) {
  const { query, before, limit = 8 } = options;
  if (!query) throw new Error('Provide a query for ranked output search.');
  const page = rankedWindow({
    source: searchable(entries, options),
    query,
    scope: ['outputs', options.tool, !!options.issuesOnly],
    before,
    limit,
    budget: Math.max(2048, Math.min(12288, Math.floor(window / 2))),
    identity: (item) => item.id,
    category: (item) => JSON.stringify([item.message.toolName, item.message.isError]),
    metadata: ({ message, id }) => ({
      ref: id,
      tool: shortLabel(message.toolName, 128),
      timestamp: message.timestamp,
      isError: message.isError,
    }),
  });
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(page) }],
    details: {
      indexPage: true,
      ...(page.before && { truncated: true }),
    },
  };
}
