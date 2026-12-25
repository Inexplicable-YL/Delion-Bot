import { delegationError } from '../assembly/capabilities/delegation';
import { MCP_INVOKE_TOOL } from '../../../capabilities/tool-search';
import type { TurnCatalog } from '../assembly/catalog';
import { directOnly } from '../../../capabilities/run-code';
import { isDeepStrictEqual } from 'node:util';
import { validateToolArguments } from './value';
export interface ToolCall {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: Record<string, unknown>;
}
interface Ticket {
  call: ToolCall;
  state: 'checking' | 'ready' | 'running';
  epoch: number;
  release: AbortController;
  signal: AbortSignal;
  children: Set<string>;
  approved?: Record<string, unknown>;
  depth: number;
}
const expired = 'Tool admission expired.';
export class ToolAdmission {
  private tickets = new Map<string, Ticket>();
  private seen = new Set<string>();
  constructor(
    private catalog: Pick<TurnCatalog, 'epoch' | 'ptc' | 'signal' | 'canDispatch' | 'canBind'> &
      Partial<Pick<TurnCatalog, 'canInvoke' | 'delegations' | 'signalFor'>>,
  ) {}
  private check(call: ToolCall) {
    const { toolName: name, parentToolCallId: parent } = call;
    if (!this.catalog.canDispatch(name)) return name + ' is unavailable under current permissions.';
    if (parent) {
      const ticket = this.tickets.get(parent);
      if (
        !ticket ||
        ticket.state !== 'running' ||
        ticket.signal.aborted ||
        ticket.epoch !== this.catalog.epoch ||
        !this.catalog.canDispatch(ticket.call.toolName)
      )
        return 'The parent tool call is not active.';
      if (ticket.depth >= 16) return 'Too many nested tool calls.';
      if (ticket.call.toolName === 'run_code' && !this.catalog.canBind(name))
        return 'This tool is not a run_code binding.';
    } else if (this.catalog.ptc && !directOnly.has(name))
      return (
        name +
        ' did not run. Use run_code with return await tools[' +
        JSON.stringify(name) +
        '](args).'
      );
    const caller = parent ? this.tickets.get(parent)?.call.toolName : undefined;
    if (parent && caller === MCP_INVOKE_TOOL && this.tickets.has(call.toolCallId)) {
      const issue = this.catalog.delegations?.verify(parent, call.toolCallId, name, call.input);
      if (issue) return delegationError(issue);
    }
    if (this.catalog.canInvoke && !this.catalog.canInvoke(name, caller))
      return 'This tool needs a current schema and an authorized caller.';
  }
  reserve(call: ToolCall) {
    const id = call.toolCallId;
    if (!id || this.seen.has(id)) return 'Duplicate or missing tool call ID';
    if (this.seen.size >= 32768 || this.tickets.size >= 2048) return 'Tool call limit reached.';
    this.seen.add(id);
    const reason = this.check(call);
    if (reason) return reason;
    const parent = call.parentToolCallId ? this.tickets.get(call.parentToolCallId) : undefined;
    if (parent?.call.toolName === MCP_INVOKE_TOOL && this.catalog.delegations) {
      const issue = this.catalog.delegations.claim(parent.call.toolCallId, {
        id,
        name: call.toolName,
        input: call.input,
      });
      if (issue) return delegationError(issue);
    }
    const release = new AbortController();
    const links = [this.catalog.signalFor?.(call.toolName) ?? this.catalog.signal, release.signal];
    if (parent) links.push(parent.signal);
    this.tickets.set(id, {
      call: { ...call },
      epoch: this.catalog.epoch,
      state: 'checking',
      release,
      signal: AbortSignal.any(links),
      children: new Set(),
      depth: parent ? parent.depth + 1 : 0,
    });
    parent?.children.add(id);
  }
  beginReview(call: ToolCall) {
    const reason = this.reserve(call);
    if (reason) return { reason } as const;
    const id = call.toolCallId;
    const ticket = this.tickets.get(id)!;
    const owns = () => this.tickets.get(id) === ticket;
    const current = () =>
      owns() &&
      ticket.epoch === this.catalog.epoch &&
      !ticket.signal.aborted &&
      !this.check(ticket.call);
    const close = () => {
      if (owns()) this.finish(id);
    };
    const accept = () => (current() ? this.admit(id) : expired);
    const approved = () =>
      current() && ticket.state === 'ready' && this.matches(ticket, call.input);
    return { signal: ticket.signal, current, owns, close, accept, approved } as const;
  }
  admit(id: string) {
    const ticket = this.tickets.get(id);
    if (
      !ticket ||
      ticket.state !== 'checking' ||
      ticket.signal.aborted ||
      ticket.epoch !== this.catalog.epoch
    )
      return expired;
    const reason = this.check(ticket.call);
    if (reason) return reason;
    if (!validateToolArguments(ticket.call.input).valid) return 'Expected JSON tool arguments.';
    ticket.approved = structuredClone(ticket.call.input);
    if (ticket.call.toolName === MCP_INVOKE_TOOL && this.catalog.delegations) {
      const issue = this.catalog.delegations.authorize({ id, input: ticket.call.input });
      if (issue) return delegationError(issue);
    }
    ticket.state = 'ready';
  }
  start(id: string, name: string, input?: unknown) {
    const ticket = this.tickets.get(id);
    if (!ticket || ticket.state !== 'ready' || ticket.call.toolName !== name) return;
    if (
      !ticket.approved ||
      ticket.signal.aborted ||
      ticket.epoch !== this.catalog.epoch ||
      this.check(ticket.call) ||
      !this.matches(ticket, input === undefined ? ticket.call.input : input)
    ) {
      this.finish(id);
      return;
    }
    ticket.state = 'running';
    return { ...ticket.call, input: structuredClone(ticket.approved) };
  }
  private matches(ticket: Ticket, input: unknown) {
    return validateToolArguments(input).valid && isDeepStrictEqual(ticket.approved, input);
  }
  active(id: string, input?: unknown) {
    const ticket = this.tickets.get(id);
    return Boolean(
      ticket &&
      ticket.state === 'running' &&
      ticket.epoch === this.catalog.epoch &&
      !ticket.signal.aborted &&
      !this.check(ticket.call) &&
      (input === undefined || this.matches(ticket, input)),
    );
  }
  signal(id: string, upstream?: AbortSignal) {
    const ticket = this.tickets.get(id);
    if (!ticket || !this.active(id)) return AbortSignal.abort(new Error(expired));
    if (upstream) ticket.signal = AbortSignal.any([ticket.signal, upstream]);
    return ticket.signal;
  }
  claim(id: string, name: string, input: unknown, upstream?: AbortSignal) {
    const call = this.start(id, name, input);
    const ticket = this.tickets.get(id);
    if (!call || !ticket) return;
    const signal = this.signal(id, upstream);
    const owns = () => this.tickets.get(id) === ticket;
    const current = () => owns() && !signal.aborted && this.active(id);
    const approved = (value: unknown) => current() && this.matches(ticket, value);
    const rewrite = async (
      proposal: Record<string, unknown>,
      review: (call: ToolCall) => Promise<string | undefined>,
    ) => {
      if (!current()) return expired;
      return this.rewrite(id, proposal, review);
    };
    const complete = () => {
      if (owns()) this.complete(id);
    };
    return { call, signal, current, approved, rewrite, complete };
  }
  async rewrite(
    id: string,
    input: Record<string, unknown>,
    authorize: (call: ToolCall) => Promise<string | undefined>,
  ) {
    const ticket = this.tickets.get(id);
    if (!ticket || !this.active(id) || ticket.children.size || !validateToolArguments(input).valid)
      return expired;
    const proposed = structuredClone(input);
    const delegated = this.check({ ...ticket.call, input: proposed });
    if (delegated) return delegated;
    const reviewed = { ...ticket.call, input: structuredClone(proposed) };
    ticket.state = 'checking';
    const reason = await authorize(reviewed);
    if (reason) return reason;
    if (
      this.tickets.get(id) !== ticket ||
      ticket.signal.aborted ||
      ticket.epoch !== this.catalog.epoch ||
      this.check(ticket.call) ||
      !isDeepStrictEqual(proposed, input) ||
      !isDeepStrictEqual(proposed, reviewed.input)
    )
      return expired;
    if (ticket.call.toolName === MCP_INVOKE_TOOL && this.catalog.delegations) {
      const issue = this.catalog.delegations.authorize({ id, input: proposed });
      if (issue) return delegationError(issue);
    }
    ticket.approved = proposed;
    ticket.state = 'running';
  }
  complete(id: string) {
    this.retire(id, false);
  }
  finish(id: string) {
    this.retire(id, true);
  }
  private retire(id: string, cancel: boolean) {
    const ticket = this.tickets.get(id);
    if (!ticket) return;
    this.tickets.delete(id);
    this.catalog.delegations?.release(id);
    if (ticket.call.parentToolCallId)
      this.tickets.get(ticket.call.parentToolCallId)?.children.delete(id);
    for (const child of ticket.children) this.finish(child);
    if (cancel) ticket.release.abort(new Error('Tool execution has ended.'));
  }
  reset() {
    for (const id of this.tickets.keys()) this.finish(id);
    this.seen.clear();
  }
}
