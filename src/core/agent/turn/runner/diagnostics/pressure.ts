import type { AttemptRow } from './metrics';
interface Timing {
  phase: 'headers' | 'firstOutput' | 'duration' | 'eventGap' | 'upload' | 'hook';
  values: number[];
}
function quantile(sorted: readonly number[], fraction: number) {
  if (!sorted.length) return;
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}
function distribution({ phase, values }: Timing) {
  if (!values.length) return;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    phase,
    samples: sorted.length,
    median: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    max: sorted.at(-1),
  };
}
function note(sample: Timing, value: number | null | undefined) {
  if (value !== undefined && value !== null) sample.values.push(value);
}
export function requestPressure(rows: readonly AttemptRow[]) {
  const durations: Timing = { phase: 'duration', values: [] };
  const headers: Timing = { phase: 'headers', values: [] };
  const first: Timing = { phase: 'firstOutput', values: [] };
  const silence: Timing = { phase: 'eventGap', values: [] };
  const uploads: Timing = { phase: 'upload', values: [] };
  const callbacks: Timing = { phase: 'hook', values: [] };
  let throttled = 0;
  let client = 0;
  let server = 0;
  let noStatus = 0;
  let beforeOutput = 0;
  let afterOutput = 0;
  let withheld = 0;
  let repeatedResponse = 0;
  let malformed = 0;
  let mismatch = 0;
  let invalidTimings = 0;
  let deliveryErrors = 0;
  let hookErrors = 0;
  let inline = 0;
  let timedOut = 0;
  let credential = 0;
  for (const row of rows) {
    const { timing, dispatch, httpStatus, durationMs, firstOutputMs } = row;
    if (httpStatus === null) noStatus++;
    else if (httpStatus === 429) throttled++;
    else if ([401, 403, 407].includes(httpStatus)) credential++;
    else if (httpStatus >= 500) server++;
    else if (httpStatus >= 400) client++;
    if (row.outcome === 'error') {
      if (firstOutputMs === null) beforeOutput++;
      else afterOutput++;
    }
    const responseCount = dispatch?.responses?.received ?? 0;
    const interim = dispatch?.responses?.interim ?? 0;
    repeatedResponse += Math.max(0, responseCount - interim - 1);
    malformed += dispatch?.responses?.invalid ?? 0;
    if (dispatch?.barrier) withheld++;
    hookErrors += dispatch?.callbacks?.failed ?? 0;
    if (row.delivery?.violation) deliveryErrors++;
    if (row.wire?.usage?.totalDelta) mismatch++;
    if (dispatch?.transfer?.outcome === 'inline') inline++;
    if (dispatch?.transfer?.outcome === 'timeout') timedOut++;
    note(uploads, dispatch?.transfer?.elapsedMs);
    note(callbacks, dispatch?.timing?.hookMs);
    if (
      durationMs !== undefined &&
      ((timing?.headerWaitMs ?? 0) > durationMs + 1 ||
        (firstOutputMs ?? 0) > durationMs + 1 ||
        (row.longestEventGapMs ?? 0) > durationMs + 1)
    ) {
      invalidTimings++;
      continue;
    }
    note(durations, durationMs);
    note(headers, timing?.headerWaitMs);
    note(first, firstOutputMs);
    note(silence, row.longestEventGapMs);
  }
  const timing = [durations, headers, first, silence, uploads, callbacks].flatMap(
    (t) => distribution(t) ?? [],
  );
  return {
    timing,
    invalidTimings,
    http: {
      throttled,
      credential,
      client,
      server,
      noStatus,
      repeatedResponse,
      malformed,
      withheld,
    },
    failures: { beforeOutput, afterOutput, deliveryErrors, hookErrors },
    uploads: { inline, timedOut },
    usageMismatch: mismatch,
  };
}
