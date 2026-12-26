import { channel } from 'node:diagnostics_channel';
import { waitFor } from '../../../provider/source';
const probes = channel('nisyro.agent.context.workspace_reads');
interface Schedule {
  signal: AbortSignal;
  parent?: AbortSignal;
  concurrent: number;
  perFileMs: number;
}
type ReadState = 'available' | 'unavailable' | 'failed' | 'expired' | 'cancelled' | 'skipped';
export async function workspaceReads<T, V>(
  targets: readonly T[],
  schedule: Schedule,
  read: (target: T, signal: AbortSignal) => Promise<V | undefined | null>,
) {
  const { parent, signal } = schedule;
  parent?.throwIfAborted();
  const started = performance.now();
  const entries = targets.entries();
  const results = new Map<number, V>();
  const states: Record<ReadState, number> = {
    available: 0,
    unavailable: 0,
    failed: 0,
    expired: 0,
    cancelled: 0,
    skipped: targets.length,
  };
  let active = 0;
  let peak = 0;
  const worker = async () => {
    while (!signal.aborted && !parent?.aborted) {
      const next = entries.next();
      if (next.done) return;
      const [index, target] = next.value;
      states.skipped--;
      active++;
      peak = Math.max(peak, active);
      const deadline = AbortSignal.timeout(schedule.perFileMs);
      const cancellation = AbortSignal.any(
        parent ? [parent, signal, deadline] : [signal, deadline],
      );
      try {
        const result = await waitFor(read(target, cancellation), cancellation);
        cancellation.throwIfAborted();
        if (result == null) states.unavailable++;
        else {
          results.set(index, result);
          states.available++;
        }
      } catch {
        if (signal.aborted || parent?.aborted) states.cancelled++;
        else if (deadline.aborted) states.expired++;
        else states.failed++;
      } finally {
        active--;
      }
    }
  };
  try {
    const count = Math.min(
      targets.length,
      Math.max(1, Math.min(8, Math.trunc(schedule.concurrent))),
    );
    await Promise.all(Array.from({ length: count }, worker));
    parent?.throwIfAborted();
    return [...results].sort(([a], [b]) => a - b).map(([, value]) => value);
  } finally {
    if (probes.hasSubscribers)
      probes.publish({ ...states, peak, elapsedMs: Math.round(performance.now() - started) });
  }
}
