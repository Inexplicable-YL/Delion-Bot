import { channel } from 'node:diagnostics_channel';
import { addAbortListener } from 'node:events';
const events = channel('nisyro.agent.turn.resources');
export type LeaseKind =
  'approval' | 'hook' | 'operation' | 'delivery' | 'preparation' | 'notification';
export type ReleaseCause = 'settled' | 'superseded' | 'cancelled' | 'timeout' | 'closed';
interface Source {
  session: string;
  turn?: string;
  signal?: AbortSignal;
}
interface Entry {
  ordinal: number;
  kind: LeaseKind;
  created: number;
  controller: AbortController;
  cleanup: Map<number, () => void>;
  signal: AbortSignal;
  remove?: () => void;
}
interface Limits {
  active: number;
  perKind: Partial<Record<LeaseKind, number>>;
}
function empty() {
  return { approval: 0, hook: 0, operation: 0, delivery: 0, preparation: 0, notification: 0 };
}
export class TurnLeases {
  private readonly items = new Map<number, Entry>();
  private readonly counts = empty();
  private readonly peak = empty();
  private readonly completed = empty();
  private readonly cancelled = empty();
  private readonly durations = empty();
  private readonly reasons: Record<ReleaseCause, number> = {
    settled: 0,
    superseded: 0,
    cancelled: 0,
    timeout: 0,
    closed: 0,
  };
  private readonly began: number;
  private ordinal = 0;
  private callbacks = 0;
  private closed = false;
  private rejected = 0;
  private failures = 0;
  private longest = 0;
  private maximum = 0;
  constructor(
    private readonly source: Source,
    private readonly limits: Limits = { active: 8192, perKind: {} },
    private readonly now: () => number = () => performance.now(),
  ) {
    this.began = now();
  }
  private owns(entry: Entry) {
    return !this.closed && this.items.get(entry.ordinal) === entry && !entry.signal.aborted;
  }
  private invoke(cleanup: () => void) {
    try {
      cleanup();
    } catch {
      this.failures++;
    }
  }
  private release(entry: Entry, cause: ReleaseCause) {
    if (this.items.get(entry.ordinal) !== entry) return false;
    this.items.delete(entry.ordinal);
    entry.remove?.();
    this.counts[entry.kind]--;
    const elapsed = Math.max(0, this.now() - entry.created);
    this.longest = Math.max(elapsed, this.longest);
    this.durations[entry.kind] += Math.round(elapsed);
    this.reasons[cause]++;
    if (cause === 'settled') this.completed[entry.kind]++;
    else this.cancelled[entry.kind]++;
    entry.controller.abort();
    const callbacks = Array.from(entry.cleanup.values()).reverse();
    entry.cleanup.clear();
    for (const cleanup of callbacks) this.invoke(cleanup);
    return true;
  }
  acquire(kind: LeaseKind, external?: AbortSignal) {
    const maximum = this.limits.perKind[kind] ?? this.limits.active;
    if (
      this.closed ||
      this.source.signal?.aborted ||
      external?.aborted ||
      this.items.size >= this.limits.active ||
      this.counts[kind] >= maximum
    ) {
      this.rejected++;
      return;
    }
    const controller = new AbortController();
    const signals = [controller.signal];
    if (this.source.signal) signals.push(this.source.signal);
    if (external) signals.push(external);
    const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
    const entry: Entry = {
      ordinal: ++this.ordinal,
      kind,
      created: this.now(),
      controller,
      signal,
      cleanup: new Map(),
    };
    this.items.set(entry.ordinal, entry);
    this.counts[kind]++;
    this.peak[kind] = Math.max(this.peak[kind], this.counts[kind]);
    this.maximum = Math.max(this.maximum, this.items.size);
    const listener = addAbortListener(signal, () => this.release(entry, 'cancelled'));
    entry.remove = () => listener[Symbol.dispose]();
    const current = () => this.owns(entry);
    return {
      signal,
      current,
      ordinal: entry.ordinal,
      close: (cause: ReleaseCause = 'settled') => this.release(entry, cause),
      onClose: (cleanup: () => void) => {
        if (!current()) {
          this.invoke(cleanup);
          return () => false;
        }
        const id = ++this.callbacks;
        entry.cleanup.set(id, cleanup);
        return () => entry.cleanup.delete(id);
      },
    };
  }
  cancel(kind: LeaseKind, cause: ReleaseCause = 'cancelled') {
    for (const entry of Array.from(this.items.values()))
      if (entry.kind === kind) this.release(entry, cause);
  }
  snapshot() {
    return {
      active: this.items.size,
      peak: this.maximum,
      accepted: this.ordinal,
      rejected: this.rejected,
      cleanupFailures: this.failures,
      longestMs: Math.round(this.longest),
      elapsedMs: Math.max(0, Math.round(this.now() - this.began)),
      open: { ...this.counts },
      highWater: { ...this.peak },
      settled: { ...this.completed },
      cancelled: { ...this.cancelled },
      reasons: { ...this.reasons },
      durationMs: { ...this.durations },
    };
  }
  close(cause: ReleaseCause = 'closed') {
    if (this.closed) return;
    this.closed = true;
    for (const entry of Array.from(this.items.values()).reverse()) this.release(entry, cause);
    if (events.hasSubscribers)
      events.publish({
        sessionId: this.source.session,
        turnId: this.source.turn,
        ...this.snapshot(),
      });
  }
}
