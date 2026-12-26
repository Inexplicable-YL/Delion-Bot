import { setTimeout as delay } from 'node:timers/promises';
export interface ChildRequest {
  requestId: number;
  name: string;
  args: string;
}
interface Reservation {
  request: ChildRequest;
  queuedAt: number;
  parallel: boolean;
  bytes: number;
}
interface Active {
  startedAt: number;
  parallel: boolean;
  work: Promise<void>;
}
interface Scheduling {
  slots: number;
  maxCalls: number;
  parallel: ReadonlySet<string>;
  signal: AbortSignal;
  execute: (request: ChildRequest) => Promise<void>;
  failed: (error: unknown) => void;
  refused: (id: number) => void;
}
export class ProgramScheduler {
  private readonly queue: Reservation[] = [];
  private readonly active = new Map<number, Active>();
  private readonly accepted = new Set<number>();
  private readonly started = new Map<number, string>();
  private readonly delivered = new Set<number>();
  private readonly received = new Set<number>();
  private exclusive = false;
  private closed = false;
  private faulted = false;
  private queuedBytes = 0;
  private peakBytes = 0;
  private peakParallel = 0;
  private peakWaiting = 0;
  private parallelCount = 0;
  private serialCount = 0;
  private waitMs = 0;
  private longestWait = 0;
  private workMs = 0;
  private rejected = 0;
  private stale = 0;
  private readonly now: () => number;
  constructor(
    private readonly settings: Scheduling,
    clock: () => number = performance.now.bind(performance),
  ) {
    if (
      !Number.isSafeInteger(settings.slots) ||
      settings.slots < 1 ||
      !Number.isSafeInteger(settings.maxCalls) ||
      settings.maxCalls < 1
    )
      throw new RangeError('Invalid program scheduling limits');
    this.now = clock;
  }
  get pending() {
    return this.queue.map(({ request }) => ({ requestId: request.requestId, name: request.name }));
  }
  get waiting() {
    return this.queue.length;
  }
  get stopped() {
    return this.closed || this.faulted || this.settings.signal.aborted;
  }
  get incomplete() {
    return this.queue.length > 0 || this.delivered.size !== this.accepted.size;
  }
  submitted(id: number) {
    return this.received.has(id);
  }
  markDispatched(request: ChildRequest) {
    if (this.stopped || !this.active.has(request.requestId) || this.started.has(request.requestId))
      throw new Error('Cannot start an inactive program call');
    this.started.set(request.requestId, request.name);
  }
  startedCalls(ids: readonly number[]) {
    return ids.flatMap((requestId) => {
      const name = this.started.get(requestId);
      return name ? [{ requestId, name }] : [];
    });
  }
  deliver(id: number, publish: () => void) {
    if (this.stopped) {
      this.stale++;
      return false;
    }
    if (!this.active.has(id) || this.delivered.has(id))
      throw new Error('Unexpected program result');
    publish();
    this.delivered.add(id);
    return true;
  }
  submit(batch: readonly ChildRequest[]) {
    this.settings.signal.throwIfAborted();
    if (this.stopped) throw new Error('Program execution has ended');
    const ids = new Set<number>();
    for (const request of batch) {
      if (
        !Number.isSafeInteger(request.requestId) ||
        request.requestId <= 0 ||
        this.received.has(request.requestId) ||
        ids.has(request.requestId)
      )
        throw new Error('Invalid program request identity');
      ids.add(request.requestId);
    }
    if (ids.size + this.received.size > Math.max(4096, this.settings.maxCalls))
      throw new Error('Program generated too many requests');
    const queuedAt = this.now();
    for (const request of batch) {
      if (this.stopped) break;
      this.received.add(request.requestId);
      if (this.accepted.size >= this.settings.maxCalls) {
        this.rejected++;
        this.settings.refused(request.requestId);
        continue;
      }
      this.accepted.add(request.requestId);
      const bytes = Buffer.byteLength(request.args);
      this.queue.push({
        request,
        queuedAt,
        parallel: this.settings.parallel.has(request.name),
        bytes,
      });
      this.queuedBytes += bytes;
    }
    this.peakWaiting = Math.max(this.peakWaiting, this.queue.length);
    this.peakBytes = Math.max(this.peakBytes, this.queuedBytes);
    this.pump();
  }
  private fail(cause: unknown) {
    if (this.stopped) return;
    this.faulted = true;
    this.settings.failed(cause);
  }
  private pump() {
    while (!this.stopped && !this.exclusive && this.active.size < this.settings.slots) {
      const slot = this.queue[0];
      if (!slot) return;
      if (!slot.parallel && this.active.size > 0) return;
      this.queue.shift();
      this.queuedBytes -= slot.bytes;
      this.launch(slot);
    }
  }
  private launch(slot: Reservation) {
    const { request, queuedAt, parallel } = slot;
    const startedAt = this.now();
    const wait = Math.max(0, startedAt - queuedAt);
    this.waitMs += wait;
    this.longestWait = Math.max(this.longestWait, wait);
    this.exclusive = !parallel;
    if (parallel) this.parallelCount++;
    else this.serialCount++;
    const id = request.requestId;
    const work = Promise.resolve()
      .then(async () => {
        if (this.stopped) return;
        await this.settings.execute(request);
        if (!this.stopped && !this.delivered.has(id))
          throw new Error('Program call ended without a result');
      })
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        const current = this.active.get(id);
        if (!current) return;
        this.active.delete(id);
        this.workMs += Math.max(0, this.now() - current.startedAt);
        if (!current.parallel) this.exclusive = false;
        this.pump();
      });
    this.active.set(id, { startedAt, work, parallel });
    this.peakParallel = Math.max(this.peakParallel, this.active.size);
  }
  snapshot() {
    return {
      received: this.received.size,
      admitted: this.accepted.size,
      refused: this.rejected,
      started: this.started.size,
      delivered: this.delivered.size,
      queued: this.queue.length,
      active: this.active.size,
      parallel: this.parallelCount,
      serial: this.serialCount,
      peakParallel: this.peakParallel,
      peakWaiting: this.peakWaiting,
      peakQueuedBytes: this.peakBytes,
      queuedMs: Math.round(this.waitMs),
      longestWaitMs: Math.round(this.longestWait),
      settledWorkMs: Math.round(this.workMs),
      stale: this.stale,
    };
  }
  close() {
    this.closed = true;
    this.queue.length = 0;
    this.queuedBytes = 0;
  }
  async drain(ms: number) {
    this.close();
    if (!this.active.size) return true;
    const finish = Promise.allSettled(Array.from(this.active.values(), (entry) => entry.work)).then(
      () => true,
    );
    const cancel = new AbortController();
    try {
      return await Promise.race([finish, delay(ms, false, { ref: false, signal: cancel.signal })]);
    } finally {
      cancel.abort();
    }
  }
}
