import { fitRetainedTurns } from './retained-turns';
import { requirePiSync, piLoaded } from '../session/store';
import { handoffNotes } from './journal/handoff';
import { earlierActivity } from './activity-records';
import { compactedRequest, requestEvidence } from './request-evidence';
import type { SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import { resolveModel, type SessionModel } from '../model/model-runtime';
import { activityCheckpoint, includeCheckpointFiles } from './checkpoint';
import { hasCompactionProgress } from './compaction';
import { resolveCompactionBudgets, resolveContextLimits } from './provider-budget';
import { messageTokens, requestProjection } from './context-usage';
import type { RequestView } from './request-prefix';
import { summaryRequests } from './summary-request';
import { normalizeFileLists, summaryFileLists } from './summary-fidelity';
import { trimSummary } from './trim-summary';

export async function planCompaction(
  { customInstructions, preparation, reason, signal, branchEntries }: SessionBeforeCompactEvent,
  model: Parameters<typeof requestProjection>[1],
  estimate: Parameters<typeof messageTokens>[1],
  selection?: () => SessionModel | undefined,
  view?: RequestView,
) {
  signal.throwIfAborted();
  const window = model.contextWindow - preparation.settings.reserveTokens;
  if (
    reason === 'threshold' &&
    !hasCompactionProgress(branchEntries, window, (message) =>
      messageTokens(message, estimate, model.id, model.inputLimits?.images?.resize, model),
    )
  )
    return { kind: 'cancel' as const };
  if (piLoaded()) {
    const projection = requirePiSync().buildSessionProjection(branchEntries);
    if (reason === 'threshold') {
      const request = requestProjection(
        projection.messages,
        model,
        estimate,
        requirePiSync().getCurrentSystemMessage,
        view,
      );
      const fitted = request.fit(request.context(request.prepared));
      if (request.measure(fitted, branchEntries).tokens < window)
        return { kind: 'cancel' as const };
    }
    fitRetainedTurns(preparation, projection, (message) =>
      messageTokens(message, estimate, model.id, model.inputLimits?.images?.resize, model),
    );
  }
  const { fileOps, tokensBefore, firstKeptEntryId, previousSummary } = preparation;
  const messages = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
  const original = compactedRequest(branchEntries, firstKeptEntryId, messages);
  const previous = branchEntries.findLast((entry) => entry.type === 'compaction');
  const previousDetails = previous?.type === 'compaction' ? previous.details : undefined;
  const earlier =
    previous?.type === 'compaction' ? earlierActivity(branchEntries, previous, messages) : [];
  const budgets = resolveCompactionBudgets(window);
  const progress = activityCheckpoint(messages, earlier, budgets.activityBudget);
  includeCheckpointFiles(fileOps, progress.changes, previousDetails);
  const local = customInstructions?.trim() === '--trim' || reason === 'overflow';
  const selected = local ? undefined : selection?.();
  const target = selected ? await resolveModel(selected) : undefined;
  signal.throwIfAborted();
  const summaryWindow = resolveContextLimits(target?.model ?? model).providerInputLimit;
  const requests = local
    ? undefined
    : summaryRequests(preparation, summaryWindow, customInstructions, target?.model.id ?? model.id);
  const notes = handoffNotes([...earlier, ...messages], budgets.handoffBudget);
  const emergency = () => {
    const previousFiles = summaryFileLists(previousSummary ?? '');
    const files = normalizeFileLists(
      [...fileOps.read, ...previousFiles.read.values],
      [...fileOps.written, ...fileOps.edited, ...previousFiles.modified.values],
    );
    const { summary, trim } = trimSummary({
      messages,
      original,
      previousSummary,
      previousDetails,
      activity: progress.text,
      notes,
      rebuiltActivity: previous?.type === 'compaction',
      overflow: reason === 'overflow',
      window,
      files,
    });
    return {
      kind: 'trim' as const,
      compaction: {
        summary,
        tokensBefore,
        firstKeptEntryId,
        details: {
          trim,
          ...files,
        },
      },
    };
  };
  if (!requests) return emergency();
  const historyLength = preparation.messagesToSummarize.length;
  Object.assign(preparation, requests);
  const evidence = [
    requestEvidence(messages, window, original),
    notes,
    progress.text &&
      'Recent activity by turn (reference only, verify current state):\n' + progress.text,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    kind: 'summary' as const,
    historyLength,
    emergency,
    target,
    evidence,
    messages,
    previousDetails,
    previousSummary,
    window,
  };
}
