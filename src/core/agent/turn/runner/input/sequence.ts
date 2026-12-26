import { channel } from 'node:diagnostics_channel';
import { waitFor } from '../../provider/source';
const events = channel('nisyro.agent.turn.steering');
function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}
interface Ticket {
  sequence: number;
  inputId: string;
  controller: AbortController;
  state: 'waiting' | 'review' | 'submitting' | 'accepted' | 'withdrawn' | 'failed' | 'closed';
  created: number;
  ready: Promise<void>;
  release: () => void;
}
interface Submission<T, R> {
  prepare: (signal: AbortSignal) => Promise<T>;
  submit: (value: T) => Promise<R>;
  current: () => boolean;
  inactive: () => Error;
  reject: (inputId: string) => void;
}
export class SteeringSequence {
  private last = Promise.resolve();
  private sequence = 0;
  private closed = false;
  private active = new Map<string, Ticket>();

  constructor(
    private readonly sessionId: string,
    private readonly turnId: string,
  ) {}
  get pending() {
    return this.active.size;
  }
  has(id: string) {
    return this.active.has(id);
  }
  private reserve(inputId: string) {
    if (this.closed || this.active.has(inputId)) return;
    const ready = this.last;
    const gate = barrier();
    this.last = Promise.all([ready, gate.promise]).then(() => undefined);
    const ticket: Ticket = {
      inputId,
      sequence: ++this.sequence,
      controller: new AbortController(),
      state: 'waiting',
      ready,
      release: gate.resolve,
      created: performance.now(),
    };
    this.active.set(inputId, ticket);
    return ticket;
  }
  private report(ticket: Ticket) {
    if (events.hasSubscribers)
      events.publish({
        sessionId: this.sessionId,
        turnId: this.turnId,
        sequence: ticket.sequence,
        status: ticket.state,
        elapsedMs: Math.round(performance.now() - ticket.created),
        depth: this.active.size,
      });
  }
  async enqueue<T, R>(id: string, work: Submission<T, R>): Promise<R> {
    const ticket = this.reserve(id);
    if (!ticket) throw work.inactive();
    const { signal } = ticket.controller;
    const check = () => {
      if (this.closed || signal.aborted || this.active.get(id) !== ticket || !work.current())
        throw work.inactive();
    };
    try {
      await waitFor(ticket.ready, signal);
      check();
      ticket.state = 'review';
      const value = await waitFor(work.prepare(signal), signal);
      check();
      ticket.state = 'submitting';
      const result = await work.submit(value);
      ticket.state = 'accepted';
      return result;
    } catch (error) {
      if (ticket.state !== 'closed' && ticket.state !== 'withdrawn') ticket.state = 'failed';
      work.reject(id);
      throw error;
    } finally {
      if (this.active.get(id) === ticket) this.active.delete(id);
      ticket.release();
      this.report(ticket);
    }
  }
  withdraw() {
    const removed: string[] = [];
    for (const ticket of this.active.values()) {
      if (ticket.state !== 'waiting' && ticket.state !== 'review') continue;
      ticket.state = 'withdrawn';
      removed.push(ticket.inputId);
      ticket.controller.abort();
    }
    return removed;
  }
  async seal() {
    this.closed = true;
    for (const ticket of this.active.values()) {
      if (ticket.state !== 'waiting' && ticket.state !== 'review') continue;
      ticket.state = 'closed';
      ticket.controller.abort();
    }
    await this.last;
  }
}
