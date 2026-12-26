export class Activity {
  private active = 0;
  private peak = 0;
  private since?: number;
  private occupied = 0;
  private weighted = 0;
  private longest = 0;
  private starts = 0;
  private ends = 0;
  private last = 0;
  private advance(now: number) {
    const next = Math.max(this.last, now);
    const delta = next - this.last;
    if (this.active) {
      this.occupied += delta;
      this.weighted += delta * this.active;
    }
    this.last = next;
  }
  begin(now: number) {
    this.advance(now);
    this.starts++;
    if (this.active === 0) this.since = this.last;
    this.active++;
    this.peak = Math.max(this.peak, this.active);
  }
  end(now: number) {
    if (!this.active) return false;
    this.advance(now);
    this.active--;
    this.ends++;
    if (!this.active && this.since !== undefined) {
      this.longest = Math.max(this.longest, this.last - this.since);
      this.since = undefined;
    }
    return true;
  }
  snapshot(now: number) {
    this.advance(now);
    const current = this.since === undefined ? 0 : this.last - this.since;
    return {
      started: this.starts,
      completed: this.ends,
      open: this.active,
      maxConcurrent: this.peak,
      busyMs: Math.round(this.occupied),
      combinedMs: Math.round(this.weighted),
      longestBusyMs: Math.round(Math.max(current, this.longest)),
    };
  }
}
export class Distribution {
  private buckets: number[];
  private total = 0;
  private maximum = 0;
  private count = 0;
  constructor(private readonly bounds: readonly number[]) {
    if (
      !bounds.length ||
      bounds.some((n, i) => !Number.isFinite(n) || n < 0 || n <= (bounds[i - 1] ?? -1))
    )
      throw new RangeError('Expected increasing non-negative bounds');
    this.buckets = Array.from({ length: bounds.length + 1 }, () => 0);
  }
  record(n: number) {
    if (!Number.isFinite(n) || n < 0) return;
    let low = 0;
    let high = this.bounds.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const bound = this.bounds[mid];
      if (bound !== undefined && n <= bound) high = mid;
      else low = mid + 1;
    }
    this.buckets[low] = (this.buckets[low] ?? 0) + 1;
    this.total += n;
    this.count++;
    this.maximum = Math.max(this.maximum, n);
  }
  private percentile(p: number) {
    if (!this.count) return;
    let remaining = Math.ceil(this.count * p);
    for (const [i, count] of this.buckets.entries()) {
      remaining -= count;
      if (remaining <= 0) return Math.min(this.maximum, this.bounds[i] ?? this.maximum);
    }
    return this.maximum;
  }
  snapshot() {
    return {
      count: this.count,
      total: Math.round(this.total),
      max: Math.round(this.maximum),
      p50Upper: this.percentile(0.5),
      p95Upper: this.percentile(0.95),
    };
  }
}
export class Intervals {
  private elapsed = 0;
  private since?: number;
  private occurrences = 0;
  start(now: number) {
    if (this.since !== undefined) return;
    this.since = now;
    this.occurrences++;
  }
  stop(now: number) {
    if (this.since === undefined) return;
    this.elapsed += Math.max(0, now - this.since);
    this.since = undefined;
  }
  snapshot(now: number) {
    return {
      count: this.occurrences,
      active: this.since !== undefined,
      elapsedMs: Math.round(
        this.elapsed + (this.since === undefined ? 0 : Math.max(0, now - this.since)),
      ),
    };
  }
}
