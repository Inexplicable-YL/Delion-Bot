import type { AttemptRow } from './metrics';
class Usage {
  private samples = 0;
  private unknown = 0;
  private input = 0;
  private output = 0;
  private read = 0;
  private write = 0;
  private bytes = 0;
  private hidden = 0;
  private images = 0;
  private omitted = 0;
  private duration = 0;
  record(row: AttemptRow) {
    this.samples++;
    if (row.inputTokens === undefined || row.outputTokens === undefined) this.unknown++;
    this.input += row.inputTokens ?? 0;
    this.output += row.outputTokens ?? 0;
    this.read += row.cacheReadTokens ?? 0;
    this.write += row.cacheWriteTokens ?? 0;
    this.bytes += row.request?.bytes ?? 0;
    this.hidden += row.delivery?.suppressed ?? 0;
    this.images += row.imageCount ?? 0;
    this.omitted += row.omittedImageCount ?? 0;
    this.duration += row.durationMs ?? 0;
  }
  summary() {
    const prompt = this.input + this.read + this.write;
    const total = prompt + this.output;
    return {
      samples: this.samples,
      unknown: this.unknown,
      prompt,
      output: this.output,
      total,
      cacheRead: this.read,
      cacheWrite: this.write,
      cacheReadRatio: prompt > 0 ? Number((this.read / prompt).toFixed(4)) : undefined,
      bytes: this.bytes,
      suppressed: this.hidden,
      images: this.images,
      omitted: this.omitted,
      durationMs: this.duration,
    };
  }
}
export function requestCosts(rows: readonly AttemptRow[]) {
  const main = new Usage();
  const summary = new Usage();
  const discarded = new Usage();
  const retry = new Usage();
  const all = new Usage();
  for (const row of rows) {
    all.record(row);
    if (row.summary) summary.record(row);
    else main.record(row);
    if (row.mediaRetry) retry.record(row);
    if (row.outcome === 'error' || row.outcome === 'steered' || row.outcome === 'aborted')
      discarded.record(row);
  }
  const spent = all.summary();
  const unused = discarded.summary();
  const retries = retry.summary();
  return {
    observed: spent,
    main: main.summary(),
    summaries: summary.summary(),
    discarded: unused,
    beforeResend: retries,
    discardedShare: spent.total ? Number((unused.total / spent.total).toFixed(4)) : undefined,
  };
}
