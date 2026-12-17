import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { requestApproval } from '../../ports';
import { readPermissionMode } from '../session/store';
import { setSessionPermissionMode } from '../session/permissions';

export function planReview(session: string) {
  let approved: AbortSignal | undefined;
  const tool: ToolDefinition = {
    name: 'exit_plan_mode',
    label: 'exit_plan_mode',
    description:
      'Use only in plan mode. Present your complete plan for review, starting with a # title. Call this tool alone as your final action. The user may approve implementation from the next step or keep planning with feedback. This call is the approval request itself: do not ask whether to proceed in plain text or with ask_user. Approval switches to automatic-approval permissions. Implementation operations follow that mode’s permission checks.',
    parameters: {
      type: 'object',
      properties: { plan: { type: 'string', pattern: '^#\\s+\\S' } },
      required: ['plan'],
    } as unknown as ToolDefinition['parameters'],
    async execute(_id, { plan }: { plan: string }, signal) {
      if (readPermissionMode(session) !== 'plan')
        throw new Error('exit_plan_mode is available only in Plan Mode.');
      if (!/^#\s+\S/.test(plan)) throw new Error('The plan must start with a # title.');
      const cancellation = signal ?? new AbortController().signal;
      const decision = await requestApproval({
        kind: 'plan',
        session,
        plan,
        signal: cancellation,
      });
      cancellation.throwIfAborted();
      if (!decision.approved) {
        if (decision.reason !== 'rejected')
          throw new Error(
            `Plan review ${decision.reason === 'cancelled' ? 'was cancelled' : 'is unavailable'}. Stay in Plan Mode and ask the user to switch modes manually.`,
          );
        throw new Error(
          `The user chose to keep planning; their feedback: ${decision.note ?? 'Revise the plan and present it again.'}`,
        );
      }
      approved = cancellation;
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ approved: true }) }],
        details: undefined,
      };
    },
  };
  return {
    tool,
    async beforeRequest() {
      const pending = approved;
      approved = undefined;
      if (!pending || pending.aborted) return;
      if (readPermissionMode(session) === 'plan')
        await setSessionPermissionMode(session, 'auto-approval');
    },
  };
}
