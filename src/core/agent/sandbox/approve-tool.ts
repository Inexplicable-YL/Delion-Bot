import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { approvalErrorCode, hostPorts, type Approval, type ApprovalGrant } from '../../ports';
import type { GateDecision } from './permission-gates';

export const deniedMessage = (message: string, approval: Approval | undefined) => {
  if (approval?.approved) return message;
  const reason = !approval
    ? ' No approval channel is available.'
    : approval.reason === 'cancelled'
      ? ' The approval was cancelled.'
      : approval.reason === 'unavailable'
        ? ' No approval channel is available.'
        : '';
  return `${message}.${reason}${approval && !approval.approved && approval.note ? ` User note: ${approval.note}` : ''}`;
};

export async function approveNonPublicRead(session: string, url: URL, signal: AbortSignal) {
  const approval = await hostPorts().desktop.approve?.({
    kind: 'tool',
    session,
    title: '读取非公开网络地址',
    fields: [{ label: '地址', value: url.toString() }],
    signal,
  });
  if (!approval?.approved) throw new Error(deniedMessage('Network access not approved', approval));
}

export function approveTool(
  tool: ToolDefinition,
  session: string,
  title: string,
  fields?: { label: string; value: string }[],
  grant?: (input: unknown) => ApprovalGrant,
): ToolDefinition {
  return {
    ...tool,
    async execute(id, input, signal, onUpdate, context) {
      const args = structuredClone(input);
      const cancellation = signal ?? new AbortController().signal;
      if (cancellation.aborted)
        return denied('The operation did not run', { approved: false, reason: 'cancelled' });
      const approval = await hostPorts().desktop.approve?.({
        kind: 'tool',
        session,
        title,
        fields: [...(fields ?? []), { label: '参数', value: JSON.stringify(args ?? {}) }],
        ...(grant && { grant: grant(args) }),
        signal: cancellation,
      });
      if (approval?.approved && !cancellation.aborted)
        return tool.execute(id, args, cancellation, onUpdate, context);
      return denied('The operation did not run', approval);
    },
  };
}

export function gatedTools(
  decision: GateDecision,
  ...args: Parameters<typeof approveTool>
): ToolDefinition[] {
  if (decision === 'deny') return [];
  return [decision === 'ask' ? approveTool(...args) : args[0]];
}

const denied = (message: string, approval: Approval | undefined) => ({
  content: [{ type: 'text' as const, text: deniedMessage(message, approval) }],
  details: { errorCode: approvalErrorCode(approval) },
  isError: true,
});
