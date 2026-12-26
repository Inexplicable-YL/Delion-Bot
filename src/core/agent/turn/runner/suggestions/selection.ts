import { channel } from 'node:diagnostics_channel';
import type { Suggestion, Concern } from './candidates';
import { suggestionsFor } from './candidates';
import { inspectActivity, type Activity } from './activity';
const reports = channel('nisyro.agent.turn.suggestions');
type Source = 'round' | 'resume' | 'compaction';
interface Options {
  source: Source;
  maxBytes: number;
  maxItems: number;
  exclude?: ReadonlySet<Concern>;
  references?: boolean;
}
function ordered(candidates: readonly Suggestion[]) {
  return [...candidates].sort(
    (a, b) =>
      b.priority - a.priority ||
      b.count - a.count ||
      (b.source ?? -1) - (a.source ?? -1) ||
      a.reason.localeCompare(b.reason, 'en'),
  );
}
function safeRef(value: string | undefined) {
  if (value && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value)) return value;
}
function evidenceOf(activity: Activity, candidate: Suggestion) {
  if (candidate.source === undefined || candidate.source < 0) return;
  const item = activity.operations[candidate.source];
  if (!item) return;
  const ref = safeRef(item.outputRef ?? item.programRef);
  if (!ref) return;
  const offset = item.callOffset;
  if (item.programRef && typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0)
    return { programRef: ref, callOffset: offset };
  return { outputRef: ref };
}
function variants(activity: Activity, candidate: Suggestion, references: boolean) {
  const text = candidate.text;
  const source = references && evidenceOf(activity, candidate);
  if (!source) return [text];
  return [text + ' ' + JSON.stringify(source), text];
}
export function selectSuggestions(activity: Activity, options: Options) {
  const started = performance.now();
  const seen = new Set(options.exclude);
  const selected: Suggestion[] = [];
  const lines: string[] = [];
  const observations = inspectActivity(activity);
  const candidates = suggestionsFor(activity, observations);
  let remaining = Number.isSafeInteger(options.maxBytes)
    ? Math.max(0, Math.min(4096, options.maxBytes))
    : 0;
  const limit = Number.isSafeInteger(options.maxItems) ? Math.min(8, options.maxItems) : 0;
  const budget = remaining;
  let omitted = 0;
  for (const candidate of ordered(candidates)) {
    if (selected.length >= limit) break;
    if (seen.has(candidate.concern)) continue;
    const choices = variants(activity, candidate, options.references === true);
    const line = choices.find((value) => Buffer.byteLength(value) + 1 <= remaining);
    if (!line) {
      omitted++;
      continue;
    }
    remaining -= Buffer.byteLength(line) + 1;
    selected.push(candidate);
    seen.add(candidate.concern);
    lines.push(line);
  }
  if (reports.hasSubscribers)
    reports.publish({
      source: options.source,
      candidates: candidates.length,
      selected: selected.map(({ reason, count }) => ({ reason, count })),
      omitted,
      partial: activity.partialHistory === true,
      bytes: budget - remaining,
      elapsedMs: Math.round(performance.now() - started),
    });
  return { lines, selected, remaining, bytes: budget - remaining };
}
