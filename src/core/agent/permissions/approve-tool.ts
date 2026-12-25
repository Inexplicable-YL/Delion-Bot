import { t as i18nT } from '../../protocol/i18n';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { approvalErrorCode, type ApprovalDenial, type ApprovalGrant } from '../../ports';
import { authorize, type ReviewAction } from './review';
import { permissionGates, type GateDecision } from './policy';
import type { SubagentType } from '../tasks/subagent-types';

export const declinedByUser =
  ' The user declined it on the confirmation card, so this attempt is over. Tell the user it did not run, and do not call it again unless the user asks for it again.';

export const deniedMessage = (message: string, approval: ApprovalDenial, declined = '') => {
  const reason =
    approval.reason === 'cancelled'
      ? ' The approval was cancelled.'
      : approval.reason === 'unavailable'
        ? ' No approval channel is available.'
        : declined;
  return `${message}.${reason}${approval.note ? ` User note: ${approval.note}` : ''}`;
};

export interface ToolConfirmation {
  title: string;
  fields: { label: string; value: string }[];
  grant?: ApprovalGrant;
  review?: ReviewAction;
  reason?: string;
}

export function confirmTool(
  tool: ToolDefinition,
  session: string,
  describe: (input: unknown) => ToolConfirmation | undefined,
  declined = '',
): ToolDefinition {
  return {
    ...tool,
    async execute(id, input, signal, onUpdate, context) {
      const cancellation = signal ?? new AbortController().signal;
      if (cancellation.aborted)
        return denied('The operation did not run', { approved: false, reason: 'cancelled' });
      const args = structuredClone(input);
      const decision = describe(args);
      if (!decision) return tool.execute(id, args, signal, onUpdate, context);
      const { review, ...confirmation } = decision;
      const approval = await authorize(
        {
          kind: 'tool',
          session,
          ...confirmation,
          signal: cancellation,
        },
        review,
        true,
      );
      if (!approval.approved) return denied('The operation did not run', approval, declined);
      if (cancellation.aborted)
        return denied('The operation did not run', { approved: false, reason: 'cancelled' });
      return tool.execute(id, args, cancellation, onUpdate, context);
    },
  };
}

export const subagentTools = (type: SubagentType, tools: ToolDefinition[]) =>
  tools.filter(({ name }) => permissionGates.subagentTool(type, name) !== 'deny');

export function gatedTools(
  decision: Exclude<GateDecision, 'review'>,
  tool: ToolDefinition,
  session: string,
  title: string,
): ToolDefinition[] {
  if (decision === 'deny') return [];
  if (decision === 'never') return [tool];
  return [
    confirmTool(tool, session, (args) => ({
      title,
      fields: [{ label: i18nT('core.parameters'), value: JSON.stringify(args ?? {}) }],
    })),
  ];
}

const denied = (message: string, approval: ApprovalDenial, declined = '') => ({
  content: [{ type: 'text' as const, text: deniedMessage(message, approval, declined) }],
  details: { errorCode: approvalErrorCode(approval) },
  isError: true,
});
