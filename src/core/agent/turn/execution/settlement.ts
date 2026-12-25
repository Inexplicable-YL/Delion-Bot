import { t as i18nT } from '../../../protocol/i18n';
import { modelError } from '../../stream/stream-failure';
import { RUNAWAY_STOP_AFTER } from '../../tools/runaway-guard';
import {
  decideOutputLimitRecovery,
  EMPTY_REPLY_REMINDER,
  emptyReply,
  outputLimitMode,
  OUTPUT_BUDGET_RETRIES,
} from '../../context/output-limit';
import type { Run, Live } from '../../session/live';
import { textOf } from '../../session/projection';
const OUTPUT_BUDGET_RETRY = 'nisyro-output-budget-retry';
const EMPTY_REPLY_RETRY = 'nisyro-empty-reply-retry';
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
  const latest = () => run.lastAssistant;
  for (
    let retry = 0;
    retry < OUTPUT_BUDGET_RETRIES && !run.cancelled && !run.runaway && !run.goalLimited;
    retry += 1
  ) {
    const decision = decideOutputLimitRecovery(latest(), retry);
    if (decision.kind !== 'retry') break;
    await entry.session.sendCustomMessage(
      {
        customType: OUTPUT_BUDGET_RETRY,
        display: false,
        content: decision.prompt,
        details: { turnId },
      },
      { triggerTurn: true },
    );
  }
  if (!run.cancelled && !run.runaway && !run.goalLimited && emptyReply(latest()))
    await entry.session.sendCustomMessage(
      {
        customType: EMPTY_REPLY_RETRY,
        display: false,
        content: EMPTY_REPLY_REMINDER,
        details: { turnId },
      },
      { triggerTurn: true },
    );
  for (let round = 0; entry.hooks && !run.cancelled && !run.runaway && !run.goalLimited; round++) {
    const reply = latest();
    if (
      reply?.role !== 'assistant' ||
      reply.stopReason !== 'stop' ||
      emptyReply(reply) ||
      reply.content.some((block) => block.type === 'toolCall')
    )
      break;
    const verdict = await entry.hooks.emit(
      child ? 'SubagentStop' : 'Stop',
      {
        last_assistant_message: textOf(reply.content.filter((block) => block.type === 'text')),
        stop_hook_active: round > 0,
      },
      entry.hooks.signal,
    );
    if (!verdict.followUp || round >= 2 || run.cancelled || entry.hooks.halted) break;
    await entry.session.sendCustomMessage(
      {
        customType: 'nisyro-hook-follow-up',
        display: false,
        content: verdict.followUp,
        details: { turnId },
      },
      { triggerTurn: true },
    );
  }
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
    const final = last.content.at(-1);
    if (final?.type === 'toolCall' && final.name === 'ask_user') {
      const result = entry.session.messages.findLast(
        (message) => message.role === 'toolResult' && message.toolCallId === final.id,
      );
      if (result?.role === 'toolResult' && !result.isError) {
        const details = result.details as { async?: boolean; autoAnswer?: string } | undefined;
        awaitingAnswer = !details?.async;
        autoAnswer = details?.autoAnswer;
      }
    }
  }
  return { status, failure, stopNotice, awaitingAnswer, autoAnswer };
}
