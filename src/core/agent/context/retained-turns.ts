import type {
  buildSessionProjection,
  SessionBeforeCompactEvent,
} from '@earendil-works/pi-coding-agent';
import { userTurn } from './journal/operations';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

export function fitRetainedTurns(
  preparation: SessionBeforeCompactEvent['preparation'],
  { entries }: ReturnType<typeof buildSessionProjection>,
  estimate: (message: AgentMessage) => number,
) {
  const start = entries.findIndex(
    ({ sourceEntry }) => sourceEntry.id === preparation.firstKeptEntryId,
  );
  if (start < 0) return;
  const turns = new Set<number>();
  let previous: string | undefined;
  for (const [index, entry] of entries.entries()) {
    const message = entry.messages[0];
    if (message?.role !== 'user') continue;
    const turn = userTurn(message);
    if (entry.sourceEntry.type === 'message' && (!turn || turn !== previous)) turns.add(index);
    previous = turn;
  }
  let remaining = preparation.settings.keepRecentTokens;
  let boundary = -1;
  for (let index = entries.length - 1; index >= start; index--) {
    const entry = entries[index]!;
    for (const message of entry.messages) {
      if (message.role !== 'system') remaining -= estimate(message);
    }
    if (remaining < 0) break;
    if (turns.has(index)) boundary = index;
  }
  if (remaining >= 0 || boundary <= start) return;
  const moved = entries
    .slice(start, boundary)
    .flatMap(({ messages }) =>
      messages.filter(
        (message) => message.role !== 'system' && message.role !== 'compactionSummary',
      ),
    );
  preparation.messagesToSummarize = [
    ...preparation.messagesToSummarize,
    ...preparation.turnPrefixMessages,
    ...moved,
  ];
  preparation.firstKeptEntryId = entries[boundary]!.sourceEntry.id;
  preparation.turnPrefixMessages = [];
  preparation.isSplitTurn = false;
}
