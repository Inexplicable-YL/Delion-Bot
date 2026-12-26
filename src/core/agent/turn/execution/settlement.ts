import { RecoveryCoordinator } from './recovery/coordinator';
import { steeringPending } from '../runner/input/ownership';
import { waitingQuestion } from './question-result';
import { t as i18nT } from '../../../protocol/i18n';
import { modelError } from '../../stream/stream-failure';
import { RUNAWAY_STOP_AFTER } from '../../tools/runaway-guard';
import { emptyReply, outputLimitMode, OUTPUT_BUDGET_RETRIES } from '../../context/output-limit';
import type { Run, Live } from '../../session/live';
import { textOf } from '../../session/projection';
export type TurnStatus = 'completed' | 'failed' | 'stopped';
export interface TurnOutcome {
  status: TurnStatus;
  failure?: string;
  stopNotice?: string;
  awaitingAnswer: boolean;
  autoAnswer?: string;
}
export async function settleResponse(
  entry: Pick<Live, 'session' | 'hooks'>,
  run: Run,
  child: boolean,
): Promise<TurnOutcome> {
  const turnId = run.id;
  const coordinator = new RecoveryCoordinator({
    turnId,
    sessionId: entry.hooks?.sessionId,
    read: () => ({
      reply: run.lastAssistant,
      cancelled: !!run.cancelled,
      runaway: !!run.runaway,
      limited: !!run.goalLimited,
      halted: !!entry.hooks?.halted,
      waiting: steeringPending(run),
      hooks: !!entry.hooks,
      current: !run.finishing && run.id === turnId,
    }),
    review: async (reply, active) => {
      const hooks = entry.hooks;
      if (!hooks) return;
      const verdict = await hooks.emit(
        child ? 'SubagentStop' : 'Stop',
        {
          last_assistant_message: textOf(reply.content.filter((block) => block.type === 'text')),
          stop_hook_active: active,
        },
        hooks.signal,
      );
      return verdict.followUp;
    },
    send: async ({ customType, content }) => {
      await entry.session.sendCustomMessage(
        { customType, display: false, content, details: { turnId } },
        { triggerTurn: true },
      );
    },
  });
  await coordinator.settle();
  return resolveOutcome(entry, run);
}
function resolveOutcome(entry: Pick<Live, 'session'>, run: Run): TurnOutcome {
  const last = run.lastAssistant;
  let status: TurnStatus = 'completed';
  let failure: string | undefined;
  let stopNotice: string | undefined;
  let awaitingAnswer = false;
  let autoAnswer: string | undefined;
  const lastLimitMode = outputLimitMode(last);
  if (run.cancelled || (last?.role === 'assistant' && last.stopReason === 'aborted'))
    status = 'stopped';
  else if (run.goalLimited) status = 'completed';
  else if (run.runaway) {
    status = 'failed';
    failure = i18nT('core.obtained_the_same_result', {
      value0: run.runaway,
      value1: RUNAWAY_STOP_AFTER,
    });
    stopNotice = failure;
  } else if (lastLimitMode) {
    status = 'failed';
    failure =
      lastLimitMode === 'tool_call'
        ? i18nT('core.output_limit_tool_call_exhausted', {
            value0: OUTPUT_BUDGET_RETRIES,
          })
        : i18nT('core.after_writing_times_the', { value0: OUTPUT_BUDGET_RETRIES });
    stopNotice = failure;
  } else if (emptyReply(last)) {
    status = 'failed';
    failure = i18nT('core.the_model_returned_empty');
    stopNotice = failure;
  } else if (last?.role === 'assistant' && last.stopReason === 'error') {
    status = 'failed';
    failure = modelError(last);
  } else if (last?.role === 'assistant') {
    const question = waitingQuestion(last, entry.session.messages);
    awaitingAnswer = !!question;
    autoAnswer = question?.autoAnswer;
  }
  return { status, failure, stopNotice, awaitingAnswer, autoAnswer };
}
