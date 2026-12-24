import { channel } from 'node:diagnostics_channel';
import { randomUUID } from 'node:crypto';
import type { NormalizedUsageCost } from './usage-normalize';
import { normalizeUsage } from './usage-normalize';
import type { SummaryFidelityCounts } from './summary-fidelity';
import type { TraceScope } from '../../data/diagnostics/trace';

export type CompactionOutcome = 'running' | 'cancelled' | 'summary' | 'trim' | 'failed';

export type CompactionFailureCode =
  | 'aborted'
  | 'overflow'
  | 'rate-limit'
  | 'auth'
  | 'timeout'
  | 'network'
  | 'context'
  | 'response'
  | 'tool-call'
  | 'budget'
  | 'unknown';

export interface CompactionAuditSummary {
  valid: boolean;
  errors: number;
  warnings: number;
  codes: Readonly<Record<string, number>>;
  fidelity?: SummaryFidelityCounts;
}

export interface CompactionUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  promptTokens: number;
  totalTokens: number;
  cost?: NormalizedUsageCost;
  anomalies?: readonly string[];
  invalid?: boolean;
}

export interface CompactionAttemptRecord {
  id: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  sessionId?: string;
  turnId?: string;
  reason: string;
  phase?: string;
  outcome: CompactionOutcome;
  model?: string;
  targetModel?: string;
  beforeTokens?: number;
  afterTokens?: number;
  beforeMessages?: number;
  afterMessages?: number;
  segments?: number;
  savedTokens?: number;
  reductionPercent?: number;
  usage?: CompactionUsage;
  failureCode?: CompactionFailureCode;
  error?: string;
  audit?: CompactionAuditSummary;
}

export interface CompactionAttemptStart {
  reason: string;
  phase?: string;
  model?: string;
  targetModel?: string;
  beforeTokens?: number;
  beforeMessages?: number;
}

export interface CompactionAttemptPatch {
  outcome: Exclude<CompactionOutcome, 'running' | 'failed'>;
  afterTokens?: number;
  afterMessages?: number;
  segments?: number;
  usage?: unknown;
  audit?: CompactionAuditSummary;
}

const maxAttempts = 64;
const diagnostics = channel('nisyro.agent.context.compaction');

const failurePatterns: readonly (readonly [CompactionFailureCode, RegExp])[] = [
  ['aborted', /\babort(?:ed)?\b|\bcancel(?:led)?\b/i],
  ['rate-limit', /\b429\b|rate.?limit|too many requests/i],
  ['auth', /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid api key/i],
  ['timeout', /timed? ?out|timeout|deadline exceeded/i],
  ['network', /\bECONN|ENOTFOUND|EAI_AGAIN|socket hang up|network error|fetch failed/i],
  ['overflow', /context (?:window|length|overflow)|too many tokens|request too large/i],
  ['tool-call', /attempted to call a tool|tool call/i],
  ['budget', /exceeds context budget|token budget|reserve/i],
  ['response', /empty (?:summary|response)|invalid (?:summary|response)|no content/i],
  ['context', /context/i],
];

export function classifyCompactionFailure(error: unknown): CompactionFailureCode {
  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : JSON.stringify(error ?? '');
  for (const [code, pattern] of failurePatterns) if (pattern.test(message)) return code;
  return 'unknown';
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);
}

export function compactionUsage(value: unknown): CompactionUsage | undefined {
  const usage = normalizeUsage(value);
  if (!usage || (usage.promptTokens <= 0 && usage.output <= 0)) return undefined;
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    promptTokens: usage.promptTokens,
    totalTokens: usage.promptTokens + usage.output,
    ...(usage.cost && { cost: usage.cost }),
    ...(usage.anomalies.length > 0 && { anomalies: usage.anomalies }),
    ...(!usage.valid && { invalid: true }),
  };
}

export function summarizeCompactionUsage(usages: readonly (CompactionUsage | undefined)[]) {
  let samples = 0;
  let promptTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costTotal = 0;
  let costSamples = 0;
  for (const usage of usages) {
    if (!usage) continue;
    samples++;
    promptTokens += usage.promptTokens;
    outputTokens += usage.output;
    cacheReadTokens += usage.cacheRead;
    cacheWriteTokens += usage.cacheWrite;
    if (usage.cost) {
      costTotal += usage.cost.total;
      costSamples++;
    }
  }
  if (!samples) return;
  return {
    samples,
    promptTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(promptTokens > 0 && {
      cachedPercent: Math.round(((cacheReadTokens + cacheWriteTokens) * 100) / promptTokens),
    }),
    ...(costSamples > 0 && { costTotal: Math.round(costTotal * 1_000_000) / 1_000_000 }),
  };
}

function publish(event: { type: string; attempt: CompactionAttemptRecord }) {
  if (!diagnostics.hasSubscribers) return;
  try {
    diagnostics.publish(event);
  } catch {
    console.error('Could not publish compaction diagnostics');
  }
}

export class CompactionDiagnostics {
  private readonly items: CompactionAttemptRecord[] = [];

  constructor(private readonly scope?: TraceScope) {}

  begin(input: CompactionAttemptStart) {
    const id = randomUUID();
    const attempt: CompactionAttemptRecord = {
      id,
      startedAt: Date.now(),
      outcome: 'running',
      reason: input.reason,
      ...this.scope?.correlation(),
      ...(input.phase && { phase: input.phase }),
      ...(input.model && { model: input.model }),
      ...(input.targetModel && { targetModel: input.targetModel }),
      ...(input.beforeTokens !== undefined && { beforeTokens: input.beforeTokens }),
      ...(input.beforeMessages !== undefined && { beforeMessages: input.beforeMessages }),
    };
    this.items.push(attempt);
    if (this.items.length > maxAttempts) this.items.splice(0, this.items.length - maxAttempts);
    if (this.scope) this.scope.compactionId = id;
    publish({ type: 'begin', attempt });
    return id;
  }

  finish(id: string, patch: CompactionAttemptPatch) {
    const attempt = this.replace(id, (current) => this.completed(current, patch));
    if (attempt) publish({ type: 'finish', attempt });
    return attempt;
  }

  fail(id: string, error: unknown, after?: { afterTokens?: number; afterMessages?: number }) {
    const attempt = this.replace(id, (current) => {
      const finishedAt = Date.now();
      const failed: CompactionAttemptRecord = {
        ...current,
        outcome: 'failed',
        finishedAt,
        durationMs: finishedAt - current.startedAt,
        failureCode: classifyCompactionFailure(error),
        error: errorMessage(error),
        ...(after?.afterTokens !== undefined && { afterTokens: after.afterTokens }),
        ...(after?.afterMessages !== undefined && { afterMessages: after.afterMessages }),
      };
      return failed;
    });
    if (attempt) publish({ type: 'fail', attempt });
    return attempt;
  }

  entries(): readonly CompactionAttemptRecord[] {
    return [...this.items];
  }

  latest(): CompactionAttemptRecord | undefined {
    return this.items.at(-1);
  }

  clear() {
    this.items.length = 0;
  }

  summary() {
    const counts: Record<string, number> = {};
    const reasons: Record<string, number> = {};
    const failureCodes: Record<string, number> = {};
    const auditCodes: Record<string, number> = {};
    let savedTokens = 0;
    let reductionSamples = 0;
    let reductionTotal = 0;
    let durationTotal = 0;
    let durationSamples = 0;
    let maxDurationMs = 0;
    let failedAudits = 0;
    let auditWarnings = 0;
    for (const item of this.items) {
      counts[item.outcome] = (counts[item.outcome] ?? 0) + 1;
      reasons[item.reason] = (reasons[item.reason] ?? 0) + 1;
      if (item.failureCode)
        failureCodes[item.failureCode] = (failureCodes[item.failureCode] ?? 0) + 1;
      if (item.savedTokens !== undefined && item.savedTokens > 0) savedTokens += item.savedTokens;
      if (item.reductionPercent !== undefined) {
        reductionSamples++;
        reductionTotal += item.reductionPercent;
      }
      if (item.durationMs !== undefined) {
        durationSamples++;
        durationTotal += item.durationMs;
        maxDurationMs = Math.max(maxDurationMs, item.durationMs);
      }
      if (item.audit) {
        if (!item.audit.valid) failedAudits++;
        auditWarnings += item.audit.warnings;
        for (const [code, count] of Object.entries(item.audit.codes))
          auditCodes[code] = (auditCodes[code] ?? 0) + count;
      }
    }
    const completed = (counts.summary ?? 0) + (counts.trim ?? 0);
    const failed = counts.failed ?? 0;
    const usage = summarizeCompactionUsage(this.items.map((item) => item.usage));
    return {
      attempts: this.items.length,
      ...(counts.running && { running: counts.running }),
      summaries: counts.summary ?? 0,
      trims: counts.trim ?? 0,
      cancelled: counts.cancelled ?? 0,
      failed,
      ...(completed + failed > 0 && {
        failureRate: Math.round((failed * 100) / (completed + failed)) / 100,
      }),
      savedTokens,
      ...(reductionSamples > 0 && {
        averageReductionPercent: Math.round(reductionTotal / reductionSamples),
      }),
      ...(durationSamples > 0 && {
        averageDurationMs: Math.round(durationTotal / durationSamples),
        maxDurationMs,
      }),
      ...(usage && { usage }),
      ...(Object.keys(reasons).length > 0 && { reasons }),
      ...(Object.keys(failureCodes).length > 0 && { failureCodes }),
      ...(failedAudits > 0 && { failedAudits }),
      ...(auditWarnings > 0 && { auditWarnings }),
      ...(Object.keys(auditCodes).length > 0 && { auditCodes }),
    };
  }

  private completed(
    current: CompactionAttemptRecord,
    patch: CompactionAttemptPatch,
  ): CompactionAttemptRecord {
    const finishedAt = Date.now();
    const savedTokens =
      current.beforeTokens !== undefined && patch.afterTokens !== undefined
        ? current.beforeTokens - patch.afterTokens
        : undefined;
    const reductionPercent =
      savedTokens !== undefined && current.beforeTokens && current.beforeTokens > 0
        ? Math.round((savedTokens * 1000) / current.beforeTokens) / 10
        : undefined;
    const usage = compactionUsage(patch.usage);
    return {
      ...current,
      outcome: patch.outcome,
      finishedAt,
      durationMs: finishedAt - current.startedAt,
      ...(patch.afterTokens !== undefined && { afterTokens: patch.afterTokens }),
      ...(patch.afterMessages !== undefined && { afterMessages: patch.afterMessages }),
      ...(patch.segments !== undefined && { segments: patch.segments }),
      ...(savedTokens !== undefined && { savedTokens }),
      ...(reductionPercent !== undefined && { reductionPercent }),
      ...(usage && { usage }),
      ...(patch.audit && { audit: patch.audit }),
    };
  }

  private replace(
    id: string,
    update: (current: CompactionAttemptRecord) => CompactionAttemptRecord,
  ) {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const next = update(this.items[index]!);
    this.items[index] = next;
    if (this.scope?.compactionId === id) this.scope.compactionId = undefined;
    return next;
  }
}
