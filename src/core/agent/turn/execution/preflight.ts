import type { ToolCallEventResult, ToolInfo } from '@earendil-works/pi-coding-agent';
import type { ToolCall, ToolAdmission } from './admission';
import { validateToolArguments } from './value';
import { waitFor } from '../provider/source';
interface PreflightPolicy {
  admission: ToolAdmission;
  before?: (request: ToolCall) => Promise<string | undefined>;
  inspect?: (
    request: ToolCall,
    definition: () => ToolInfo | undefined,
    signal: AbortSignal,
  ) => Promise<ToolCallEventResult | undefined>;
  wrapped: (name: string) => boolean;
  checkEdit: (name: string, input: Record<string, unknown>) => string | undefined;
  deny: (id: string) => void;
}
const stale = 'The tool request is no longer active.';
function denied(reason: string) {
  return { block: true as const, reason };
}
export class ToolPreflight {
  constructor(private readonly policy: PreflightPolicy) {}
  async review(
    call: ToolCall,
    definition: () => ToolInfo | undefined,
  ): Promise<ToolCallEventResult | undefined> {
    const { toolCallId: id, toolName: name } = call;
    const ticket = this.policy.admission.beginReview(call);
    if (ticket.reason !== undefined) {
      this.policy.deny(id);
      return denied(ticket.reason);
    }
    let accepted = false;
    try {
      if (!validateToolArguments(call.input).valid) return denied('Expected JSON tool arguments.');
      if (this.policy.inspect) {
        const verdict = await waitFor(
          this.policy.inspect(call, definition, ticket.signal),
          ticket.signal,
        );
        if (!ticket.current()) return denied(stale);
        if (verdict?.block) return verdict;
      }
      const issue = this.policy.checkEdit(name, call.input);
      if (issue) return denied(issue);
      const reason = ticket.accept();
      if (reason) return denied(reason);
      if (!this.policy.wrapped(name) && this.policy.before) {
        const request = { ...call, input: structuredClone(call.input) };
        const blocked = await waitFor(this.policy.before(request), ticket.signal);
        if (blocked) return denied(blocked);
        if (!ticket.approved()) return denied(stale);
      }
      accepted = true;
    } catch (error) {
      if (ticket.signal.aborted || !ticket.owns()) return denied(stale);
      throw error;
    } finally {
      if (!accepted && ticket.owns()) {
        ticket.close();
        this.policy.deny(id);
      }
    }
  }
}
