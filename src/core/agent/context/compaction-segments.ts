import { waitFor } from '../turn/provider/source';
import { createHash } from 'node:crypto';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Usage } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { checkpointExcerpt } from './checkpoint-window';
import { userTurn } from './journal/operations';
import { fitTokenExcerpt, projectionCost } from './text-cost';
import { requestEvidence } from './request-evidence';
import { resolveCompactionBudgets } from './provider-budget';
import { formatFileLists, normalizeFileLists, stripFileLists } from './summary-fidelity';

const stored = z.object({
  segments: z.array(z.object({ summary: z.string(), request: z.string() })),
});
type Segment = z.infer<typeof stored>['segments'][number];
type Generated = { text: string; usage: Usage };
type Generate = (messages: AgentMessage[], signal: AbortSignal) => Promise<Generated>;

export function historySegments(
  messages: AgentMessage[],
  limit: number,
  estimate: (message: AgentMessage) => number,
) {
  const groups: AgentMessage[][] = [];
  let start = 0;
  let tokens = 0;
  let previous: string | undefined;
  let boundary = 0;
  let before = 0;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      const turn = userTurn(message);
      if (!turn || turn !== previous) {
        boundary = index;
        before = tokens;
      }
      previous = turn;
    }
    const cost = estimate(message);
    if (index > start && tokens + cost > limit && message.role !== 'toolResult') {
      if (boundary > start) {
        groups.push(messages.slice(start, boundary));
        start = boundary;
        tokens -= before;
      }
      if (index > start && tokens + cost > limit) {
        groups.push(messages.slice(start, index));
        start = index;
        tokens = 0;
      }
    }
    tokens += cost;
  }
  if (start < messages.length) groups.push(messages.slice(start));
  return groups;
}

function digest(route: string, messages: AgentMessage[]) {
  const hash = createHash('sha256').update(route);
  for (const message of messages) hash.update(JSON.stringify(message));
  return hash.digest('hex');
}

export class SegmentPreview {
  private current?: {
    key: string;
    length: number;
    controller: AbortController;
    result: Promise<Generated | undefined>;
  };
  private failure?: { key: string; retry: number };

  clear() {
    this.current?.controller.abort();
    this.current = undefined;
  }

  start(route: string, messages: AgentMessage[], generate: Generate) {
    if (!messages.length) return;
    if (
      this.current &&
      this.current.length <= messages.length &&
      digest(route, messages.slice(0, this.current.length)) === this.current.key
    )
      return;
    const key = digest(route, messages);
    if (this.failure?.key === key && Date.now() < this.failure.retry) return;
    this.clear();
    const controller = new AbortController();
    const snapshot = structuredClone(messages);
    const result = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return generate(snapshot, controller.signal);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          this.failure = { key, retry: Date.now() + 60000 };
          this.current = undefined;
        }
        return undefined;
      });
    this.current = { key, length: messages.length, controller, result };
  }

  async take(route: string, messages: AgentMessage[], signal: AbortSignal) {
    const current = this.current;
    if (!current) return;
    if (
      current.length > messages.length ||
      messages[current.length]?.role === 'toolResult' ||
      digest(route, messages.slice(0, current.length)) !== current.key
    ) {
      this.clear();
      return;
    }
    const abort = () => current.controller.abort();
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const value = await waitFor(current.result, signal);
      signal.throwIfAborted();
      if (
        value &&
        this.current === current &&
        !current.controller.signal.aborted &&
        digest(route, messages.slice(0, current.length)) === current.key
      )
        return { length: current.length, value };
    } finally {
      signal.removeEventListener('abort', abort);
      if (this.current === current) this.current = undefined;
    }
  }
}

export function segmentRecord(messages: AgentMessage[], summary: string): Segment {
  return { summary, request: requestEvidence(messages, 4096) };
}

export function rebuildHandoff(
  previousSummary: string | undefined,
  details: unknown,
  added: Segment[],
  evidence: string,
  window: number,
  modelId: string,
  files?: { readFiles: readonly string[]; modifiedFiles: readonly string[] },
) {
  const prior = stored.safeParse(details);
  const fallbackSummary = previousSummary ? stripFileLists(previousSummary) : '';
  const earlier = prior.success
    ? prior.data.segments
    : fallbackSummary
      ? [{ summary: fallbackSummary, request: '' }]
      : [];
  const segments = [...earlier, ...added];
  const count = (value: string) => projectionCost(value, modelId);
  const fit = (value: string, budget: number) =>
    count(value) <= budget
      ? value
      : fitTokenExcerpt(budget, (bytes) => checkpointExcerpt(value, bytes), count);
  const budget = resolveCompactionBudgets(window).segmentRebuildBudget;
  if (segments.length > 8) {
    const old = segments.splice(0, segments.length - 7);
    segments.unshift({
      summary: fit(old.map((part) => part.summary).join('\n\n'), Math.floor(budget / 3)),
      request: old[0]!.request,
    });
  }
  const status = fit(evidence, Math.floor(budget / 4));
  const requests = [
    ...new Set(
      segments
        .slice(0, -1)
        .map((part) => part.request)
        .filter(Boolean),
    ),
  ];
  const ledger = fit(requests.join('\n'), Math.floor(budget / 5));
  const lists = normalizeFileLists(files?.readFiles ?? [], files?.modifiedFiles ?? []);
  let listBudget = Math.floor(budget / 3);
  let omitted = 0;
  const listed = (paths: readonly string[]) =>
    paths.filter((path) => {
      const cost = count(path + '\n');
      if (cost > listBudget) {
        omitted++;
        return false;
      }
      listBudget -= cost;
      return true;
    });
  const modifiedFiles = listed(lists.modifiedFiles);
  const rendered = formatFileLists(listed(lists.readFiles), modifiedFiles);
  const fileLists = omitted ? omitted + ' more file paths omitted.\n\n' + rendered : rendered;
  let remaining = Math.max(
    0,
    budget - count(status) - count(ledger) - count(fileLists) - segments.length * 6,
  );
  const summaries: string[] = [];
  for (const [index, part] of segments.entries()) {
    const share = Math.floor(remaining / (segments.length - index));
    const summary = fit(part.summary, share);
    summaries.push(summary);
    remaining -= count(summary);
  }
  return {
    segments,
    ...lists,
    summary: fit([...summaries, ledger, status, fileLists].filter(Boolean).join('\n\n'), budget),
  };
}

export function combinedUsage(items: Usage[]) {
  return items.slice(1).reduce((total, usage) => {
    for (const key of [
      'input',
      'output',
      'cacheRead',
      'cacheWrite',
      'totalTokens',
      'reasoning',
      'imageOutput',
      'cacheWrite1h',
    ] as const) {
      if (usage[key] !== undefined) total[key] = (total[key] ?? 0) + usage[key];
    }
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const) {
      total.cost[key] = (total.cost[key] ?? 0) + (usage.cost[key] ?? 0);
    }
    if (!usage.cost.totalFromProvider) delete total.cost.totalFromProvider;
    return total;
  }, structuredClone(items[0]!));
}
