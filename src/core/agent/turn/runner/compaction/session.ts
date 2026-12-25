import { hasCompactionProgress } from '../../../context/compaction';
import { messageTokens, projectedUsage } from '../../../context/context-usage';
import { requirePiSync } from '../../../session/store';
import { CompactionScheduler } from './scheduler';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { RequestView } from '../../../context/request-prefix';
interface Owner {
  session: AgentSession;
  extraCompacting?: boolean;
  requestView?: RequestView;
  run?: { cancelled?: unknown; goalLimited?: boolean; summaryFailed?: boolean };
}
export function sessionCompaction(
  entry: Owner,
  options: {
    enabled: boolean;
    threshold: number;
    customTrigger: boolean;
    pending: () => boolean;
    error: (error: unknown) => void;
  },
) {
  const { session, run } = entry;
  const model = session.model;
  const sameModel = () => {
    const current = session.model;
    return (
      current?.id === model?.id &&
      current?.provider === model?.provider &&
      current?.api === model?.api &&
      current?.baseUrl === model?.baseUrl &&
      current?.contextWindow === model?.contextWindow
    );
  };
  const onBranch = () => session.sessionManager.getBranch();
  return new CompactionScheduler({
    lifecycle: () => ({
      enabled: options.enabled && !!model,
      cancelled: Boolean(run?.cancelled || run?.goalLimited),
      busy: Boolean(entry.extraCompacting || session.isCompacting),
      active: !!run && entry.run === run && entry.session === session && sameModel(),
      pendingInput: options.pending(),
      threshold: options.threshold,
      customTrigger: options.customTrigger,
      summaryFailed: run?.summaryFailed === true,
    }),
    usage: () => projectedUsage(session, session.getContextUsage(), entry.requestView) ?? undefined,
    revision: () => {
      const branch = onBranch();
      return JSON.stringify([branch.length, branch.at(-1)?.id, model?.provider, model?.id]);
    },
    progress: (threshold) =>
      hasCompactionProgress(onBranch(), threshold, (message) =>
        messageTokens(
          message,
          requirePiSync().estimateTokens,
          model?.id,
          model?.inputLimits?.images?.resize,
          model,
        ),
      ),
    enter: () => {
      entry.extraCompacting = true;
      return () => {
        entry.extraCompacting = false;
      };
    },
    warm: () => {
      if (!entry.requestView?.precompute) return false;
      entry.requestView.precompute();
      return true;
    },
    run: (trim) => session.compact(trim ? '--trim' : undefined),
    error: options.error,
  });
}
