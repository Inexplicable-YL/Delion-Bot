import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage } from '@earendil-works/pi-ai';
const events = channel('nisyro.agent.stream.termination');
export type Termination = 'result' | 'event' | 'cancelled' | 'steered' | 'timeout' | 'failure';
type Cleanup = 'listener' | 'watchdog' | 'cancellation' | 'transport' | 'observation' | 'meter';
interface Options {
  controller: AbortController;
  signal?: AbortSignal;
  cancel: () => void;
  dispose: () => void;
}
type Account = (message: AssistantMessage) => void;
export class StreamTermination {
  private owner?: Termination;
  private listening = false;
  private listener?: () => void;
  private disposed = false;
  private released = false;
  private delivered = false;
  private finalized = false;
  private account?: Account;
  private metered = 0;
  private duplicate = 0;
  private readonly failures = new Set<Cleanup>();
  private readonly start = performance.now();
  constructor(private readonly options: Options) {}
  get closed() {
    return this.owner !== undefined;
  }
  private clean(kind: Cleanup, callback: () => void) {
    try {
      callback();
    } catch {
      this.failures.add(kind);
    }
  }
  listen() {
    if (this.closed || this.listening) return;
    const { signal, cancel } = this.options;
    if (signal?.aborted) {
      cancel();
      return;
    }
    signal?.addEventListener('abort', cancel, { once: true });
    this.listening = true;
  }
  attach(unsubscribe: (() => void) | undefined) {
    if (!unsubscribe) return;
    if (this.closed || this.released) {
      this.clean('listener', unsubscribe);
      return;
    }
    const previous = this.listener;
    this.listener = unsubscribe;
    if (previous) this.clean('listener', previous);
  }
  private detach() {
    if (this.released) return;
    this.released = true;
    const unsubscribe = this.listener;
    this.listener = undefined;
    if (unsubscribe) this.clean('listener', unsubscribe);
  }
  private stop() {
    if (this.disposed) return;
    this.disposed = true;
    const { signal, cancel, dispose } = this.options;
    if (this.listening) {
      this.listening = false;
      this.clean('cancellation', () => signal?.removeEventListener('abort', cancel));
    }
    this.detach();
    this.clean('watchdog', dispose);
  }
  startMeter(account: Account | undefined, aborted: () => AssistantMessage) {
    if (!account) return;
    if (this.account) throw Error('Previous provider request is not settled');
    this.account = account;
    if (this.closed || this.options.signal?.aborted) this.meter(aborted());
  }
  meter(message: AssistantMessage) {
    const account = this.account;
    if (!account) return;
    this.account = undefined;
    this.metered++;
    this.clean('meter', () => account(message));
  }
  observe(callback: () => void) {
    this.clean('observation', callback);
  }
  end(reason: Termination, deliver: () => void) {
    if (this.closed) {
      this.duplicate++;
      return false;
    }
    this.owner = reason;
    this.stop();
    try {
      deliver();
      this.delivered = true;
      return true;
    } finally {
      if (reason !== 'result' && reason !== 'event') this.abort();
    }
  }
  private abort() {
    const { controller } = this.options;
    if (!controller.signal.aborted) this.clean('transport', () => controller.abort());
  }
  finish() {
    if (this.finalized) return;
    this.finalized = true;
    this.stop();
    if (!this.delivered) this.abort();
    if (events.hasSubscribers)
      events.publish({
        reason: this.owner,
        delivered: this.delivered,
        metered: this.metered,
        unsettled: this.account !== undefined,
        suppressed: this.duplicate,
        failures: [...this.failures],
        durationMs: Math.round(performance.now() - this.start),
      });
  }
}
