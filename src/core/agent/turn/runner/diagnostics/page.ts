import { decodeAttempt, type AttemptRow } from './metrics';
import { RequestIndex } from './requests';
import { requestCosts } from './costs';
import { requestPressure } from './pressure';
import { reportPage, type ContextQuery } from '../../../context/report/page';
import { encodedSize } from '../../../context/text-navigation';
interface Stored {
  metrics: string;
}
function compact(row: AttemptRow, index: RequestIndex) {
  return {
    chain: index.entry(row),
    outcome: row.outcome,
    failure: row.failure,
    httpStatus: row.httpStatus,
    summary: row.summary,
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    firstOutputMs: row.firstOutputMs,
    firstEventMs: row.firstEventMs,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    requestBytes: row.request?.bytes,
    mediaRetry: row.mediaRetry,
    mediaFallback: row.mediaFallback,
    violation: row.delivery?.violation,
    barrier: row.dispatch?.barrier,
    transfer: row.dispatch?.transfer?.outcome,
    compact: true,
  };
}
function project(row: AttemptRow, index: RequestIndex, limit: number) {
  const { identity: _identity, ...fields } = row;
  const full = { ...fields, chain: index.entry(row) };
  if (encodedSize(full) <= limit) return full;
  const short = compact(row, index);
  if (encodedSize(short) <= limit) return short;
  return {
    chain: index.entry(row)?.id,
    outcome: row.outcome,
    failure: row.failure,
    httpStatus: row.httpStatus,
    durationMs: row.durationMs,
    firstOutputMs: row.firstOutputMs,
    compact: true,
  };
}
export function attemptsPage(
  query: ContextQuery,
  window: number,
  records: readonly Stored[],
  corrupt: () => void,
) {
  const rows: AttemptRow[] = [];
  let invalid = 0;
  for (const record of records) {
    const row = decodeAttempt(record.metrics);
    if (!row) {
      corrupt();
      invalid++;
      continue;
    }
    rows.push(row);
  }
  const completed = rows.filter((row) => row.outcome !== 'steered' && row.outcome !== 'aborted');
  const errors = completed.filter((row) => row.outcome === 'error').length;
  const failureRate = completed.length ? errors / completed.length : null;
  const index = new RequestIndex(rows);
  const chains = index.summary();
  const budget = Math.min(12288, Math.max(2048, Math.floor(window / 3)));
  const summary = { errors, failureRate, invalid, chains };
  const costs = requestCosts(rows);
  const pressure = requestPressure(rows);
  const options = [
    { ...summary, costs, pressure },
    { ...summary, pressure, observed: costs.observed },
    { ...summary, observed: costs.observed },
    summary,
  ];
  const header = options.find((option) => encodedSize(option) <= budget * 0.29) ?? summary;
  const limit = Math.max(384, budget - encodedSize(header) - 512);
  return reportPage(
    query,
    window,
    header,
    rows.map((row) => project(row, index, limit)),
  );
}
