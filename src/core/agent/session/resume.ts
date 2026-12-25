import type { AgentSession, SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { t } from '../../protocol/i18n';
import { GOAL_ROUND } from '../goal/goal-continuation';
import { GOAL } from '../goal/goal-evidence';

export const STOPPED_RUN = 'nisyro-stopped-run';
export const RESUME_RUN = 'nisyro-resume-run';
const stoppedRun = z.object({
  turnId: z.string().uuid(),
  readOnly: z.boolean(),
  goal: z.boolean(),
});

export function resumableRun(branch: SessionEntry[]) {
  const last = branch.findLast(
    (item) =>
      item.type === 'message' ||
      (item.type === 'custom' && (item.customType === STOPPED_RUN || item.customType === GOAL)) ||
      (item.type === 'custom_message' &&
        (item.customType === RESUME_RUN || item.customType === GOAL_ROUND)),
  );
  if (last?.type !== 'custom' || last.customType !== STOPPED_RUN) return;
  const parsed = stoppedRun.safeParse(last.data);
  if (parsed.success) return { resumeId: last.id, ...parsed.data };
}

export function prepareResume(session: AgentSession, resumeId: string) {
  const stopped = resumableRun(session.sessionManager.getBranch());
  if (!stopped || stopped.resumeId !== resumeId) throw new Error(t('core.no_stopped_run'));
  const { turnId } = stopped;
  const last = session.messages.findLast((message) => message.role !== 'custom');
  const draft =
    last?.role === 'assistant' && last.stopReason === 'aborted'
      ? last.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('')
          .slice(-2400)
      : '';
  const content = [
    'Resume the interrupted task from the last confirmed result. Check the current state before repeating any operation that may have changed it.',
    draft &&
      `Continue without repeating the end of your partial answer. Treat this excerpt as context only: ${JSON.stringify(draft)}`,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    ...stopped,
    start: () =>
      session.sendCustomMessage(
        { customType: RESUME_RUN, display: false, content, details: { turnId } },
        { triggerTurn: true },
      ),
  };
}
