import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { requirePiSync } from '../session/store';
import { resolveContextLimits } from './provider-budget';
import { reminderParts, reminderPrefix } from './system-reminder/batch';

export function compactionWindow(model: { contextWindow: number; maxTokens: number }) {
  return resolveContextLimits(model).providerInputLimit;
}

export function hasCompactionProgress(
  branch: SessionEntry[],
  window: number,
  estimate: (message: AgentMessage) => number,
) {
  const previous = branch.findLastIndex((entry) => entry.type === 'compaction');
  if (previous < 0) return true;
  const { sessionEntryToContextMessages } = requirePiSync();
  let needed = Math.min(8192, Math.ceil(window / 2));
  for (let i = branch.length - 1; i > previous; i--) {
    for (const message of sessionEntryToContextMessages(branch[i]!)) {
      if (message.role === 'custom' && !message.display) {
        for (const part of reminderParts(message))
          if (!part.customType.startsWith(reminderPrefix)) needed -= estimate(part);
      } else needed -= estimate(message);
      if (needed <= 0) return true;
    }
  }
  return false;
}

export function isSummaryFailure(message: string) {
  return /^(?:Auto-compaction failed: )?(?:Turn prefix )?summarization (?:failed|attempted to call a tool)/i.test(
    message,
  );
}
