import type { SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import { resolveModel, type SessionModel } from '../model/model-runtime';
import { modelInputMessages } from '../session/message-input';
import { activityCheckpoint, includeCheckpointFiles } from './checkpoint';
import { hasCompactionProgress, compactionWindow } from './compaction';
import { messageTokens } from './context-usage';
import { prepareSummaryResults } from './result-budget';
import { trimSummary } from './trim-summary';

export async function planCompaction(
  { customInstructions, preparation, reason, signal, branchEntries }: SessionBeforeCompactEvent,
  contextWindow: number,
  estimate: Parameters<typeof messageTokens>[1],
  selection?: () => SessionModel | undefined,
) {
  signal.throwIfAborted();
  const window = contextWindow - preparation.settings.reserveTokens;
  if (
    reason === 'threshold' &&
    !hasCompactionProgress(branchEntries, window, (message) => messageTokens(message, estimate))
  )
    return { kind: 'cancel' as const };
  const { fileOps, tokensBefore, firstKeptEntryId, previousSummary } = preparation;
  const messages = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
  const progress = activityCheckpoint(messages);
  const previous = branchEntries.findLast((entry) => entry.type === 'compaction');
  const previousDetails = previous?.type === 'compaction' ? previous.details : undefined;
  includeCheckpointFiles(fileOps, progress.changes, previousDetails);
  if (customInstructions?.trim() === '--trim' || reason === 'overflow') {
    const { summary, trim } = trimSummary({
      messages,
      previousSummary,
      previousDetails,
      activity: progress.text,
      overflow: reason === 'overflow',
      window,
    });
    return {
      kind: 'trim' as const,
      compaction: {
        summary,
        tokensBefore,
        firstKeptEntryId,
        details: {
          trim,
          modifiedFiles: [...new Set([...fileOps.written, ...fileOps.edited])],
          readFiles: [...fileOps.read],
        },
      },
    };
  }
  const selected = selection?.();
  const target = selected ? await resolveModel(selected) : undefined;
  signal.throwIfAborted();
  const summaryWindow = target ? Math.min(window, compactionWindow(target.model)) : window;
  const summarized = modelInputMessages(preparation.messagesToSummarize);
  const prefix = modelInputMessages(preparation.turnPrefixMessages);
  const prepared = prepareSummaryResults([...summarized, ...prefix], summaryWindow);
  preparation.messagesToSummarize = prepared.slice(0, summarized.length);
  preparation.turnPrefixMessages = prepared.slice(summarized.length);
  const evidence =
    progress.text &&
    'Recent activity by turn (reference only, verify current state):\n' + progress.text;
  return { kind: 'summary' as const, target, evidence };
}
