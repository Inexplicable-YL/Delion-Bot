import type { TurnCatalog } from '../assembly/catalog';
import { directOnly } from '../../../capabilities/run-code';
export interface ToolCall {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: Record<string, unknown>;
}
interface Ticket {
  call: ToolCall;
  epoch: number;
  state: 'checking' | 'ready' | 'running';
}
export class ToolAdmission {
  private tickets = new Map<string, Ticket>();
  private seen = new Set<string>();
  constructor(private catalog: TurnCatalog) {}
  private check(call: ToolCall) {
    const { toolName: name, parentToolCallId: parent } = call;
    if (!this.catalog.canDispatch(name)) return name + ' is unavailable under current permissions.';
    if (parent) {
      const ticket = this.tickets.get(parent);
      if (!ticket || ticket.state !== 'running' || ticket.epoch !== this.catalog.epoch)
        return 'The parent tool call is not active.';
      if (ticket.call.toolName === 'run_code' && !this.catalog.canBind(name))
        return 'This tool is not a run_code binding.';
    } else if (this.catalog.ptc && !directOnly.has(name)) {
      return (
        name +
        ' did not run. Use run_code with return await tools[' +
        JSON.stringify(name) +
        '](args).'
      );
    }
  }
  reserve(call: ToolCall) {
    if (!call.toolCallId || this.seen.has(call.toolCallId))
      return 'Duplicate or missing tool call ID';
    this.seen.add(call.toolCallId);
    const reason = this.check(call);
    if (reason) return reason;
    this.tickets.set(call.toolCallId, { call, epoch: this.catalog.epoch, state: 'checking' });
  }
  admit(id: string) {
    const ticket = this.tickets.get(id);
    if (!ticket || ticket.state !== 'checking' || ticket.epoch !== this.catalog.epoch)
      return 'Tool admission expired.';
    const reason = this.check(ticket.call);
    if (reason) return reason;
    ticket.state = 'ready';
  }
  start(id: string, name: string) {
    const ticket = this.tickets.get(id);
    if (
      !ticket ||
      ticket.state !== 'ready' ||
      ticket.call.toolName !== name ||
      ticket.epoch !== this.catalog.epoch ||
      this.check(ticket.call)
    )
      return;
    ticket.state = 'running';
    return ticket.call;
  }
  active(id: string) {
    const ticket = this.tickets.get(id);
    return Boolean(
      ticket &&
      ticket.epoch === this.catalog.epoch &&
      ticket.state === 'running' &&
      !this.check(ticket.call),
    );
  }
  finish(id: string) {
    this.tickets.delete(id);
  }
  reset() {
    this.tickets.clear();
    this.seen.clear();
  }
}
