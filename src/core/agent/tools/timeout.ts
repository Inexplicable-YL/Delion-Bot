import { AsyncLocalStorage } from 'node:async_hooks';

const activeDeadlines = new AsyncLocalStorage<readonly ReturnType<typeof deadline>[]>();

class TimeoutReason extends Error {
  override name = 'TimeoutReason';

  constructor(
    readonly code: string,
    readonly timeoutMs: number,
  ) {
    super(`${code} after ${timeoutMs}ms`);
  }
}

export function clampTimeout(requested: number | undefined, fallback: number, maximum: number) {
  if (requested !== undefined && (!Number.isFinite(requested) || requested <= 0))
    throw new Error('timeout must be a positive finite number');
  return Math.min(requested ?? fallback, maximum);
}

export function deadline(upstream: AbortSignal | undefined, timeoutMs: number, code: string) {
  const timer = new AbortController();
  const signal = upstream ? AbortSignal.any([upstream, timer.signal]) : timer.signal;
  let remaining = timeoutMs;
  let startedAt = performance.now();
  let paused = 0;
  let disposed = false;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    startedAt = performance.now();
    handle = setTimeout(() => timer.abort(new TimeoutReason(code, timeoutMs)), remaining);
  };
  if (timeoutMs > 0 && !signal.aborted) arm();
  return {
    timeoutMs,
    code,
    signal,
    pause() {
      if (disposed) return;
      if (paused++ === 0 && handle) {
        remaining = Math.max(0, remaining - (performance.now() - startedAt));
        clearTimeout(handle);
        handle = undefined;
      }
    },
    resume() {
      if (disposed) return;
      if (--paused === 0 && timeoutMs > 0 && !signal.aborted) arm();
    },
    [Symbol.dispose]() {
      disposed = true;
      clearTimeout(handle);
    },
  };
}

export function withDeadline<T>(limit: ReturnType<typeof deadline>, work: () => T): T {
  return activeDeadlines.run([...(activeDeadlines.getStore() ?? []), limit], work);
}

export function toolTimeoutMs(fallback: number): number {
  return (
    activeDeadlines.getStore()?.findLast((limit) => limit.code === 'TOOL_TIMEOUT')?.timeoutMs ??
    fallback
  );
}

export function hasDeadline(code: string): boolean {
  return activeDeadlines.getStore()?.some((limit) => limit.code === code) ?? false;
}

export async function runWithDeadline<T>(
  upstream: AbortSignal | undefined,
  timeoutMs: number,
  code: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  using limit = deadline(upstream, timeoutMs, code);
  return await withDeadline(limit, () => work(limit.signal));
}

export async function waitForUser<T>(work: () => Promise<T>): Promise<T> {
  const limits = activeDeadlines.getStore() ?? [];
  for (const limit of limits) limit.pause();
  try {
    return await work();
  } finally {
    for (const limit of limits) limit.resume();
  }
}

export function timeoutOf(signal: AbortSignal, code: string) {
  const reason: unknown = signal.reason;
  return reason instanceof TimeoutReason && reason.code === code ? reason : undefined;
}
