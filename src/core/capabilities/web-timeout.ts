import { runWithDeadline, toolTimeoutMs } from '../agent/tools/timeout';

export const WEB_TIMEOUT_MS = 120_000;

export function withWebTimeout<T>(
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
) {
  return runWithDeadline(signal, toolTimeoutMs(WEB_TIMEOUT_MS), 'WEB_TIMEOUT', work);
}
