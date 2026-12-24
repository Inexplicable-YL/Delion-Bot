import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import {
  compactionUsage,
  summarizeCompactionUsage,
  type CompactionDiagnostics,
} from '../compaction-diagnostics';
import { auditCompaction } from '../compaction-audit';
import { compactionLineage } from '../compaction-lineage';
import { projectionCost } from '../text-cost';

export interface CompactionReportInput {
  branch: readonly SessionEntry[];
  diagnostics?: CompactionDiagnostics;
  modelId?: string;
  window?: number;
}

function storedRows(
  branch: readonly SessionEntry[],
  modelId: string | undefined,
  window: number | undefined,
) {
  const entryIds = new Set(branch.map((entry) => entry.id).filter(Boolean));
  const lineage = new Map(compactionLineage(branch).rows.map((row) => [row.id, row]));
  const rows = [];
  for (const entry of branch) {
    if (entry.type !== 'compaction') continue;
    const audit = auditCompaction({
      summary: entry.summary,
      details: 'details' in entry ? entry.details : undefined,
      beforeTokens: entry.tokensBefore,
      firstKeptEntryId: entry.firstKeptEntryId,
      entryIds,
      modelId,
      ...(window !== undefined && { window }),
    });
    const details = 'details' in entry ? entry.details : undefined;
    const record =
      details && typeof details === 'object' ? (details as Record<string, unknown>) : {};
    const segments = Array.isArray(record.segments) ? record.segments.length : undefined;
    const modifiedFiles = Array.isArray(record.modifiedFiles) ? record.modifiedFiles.length : 0;
    const readFiles = Array.isArray(record.readFiles) ? record.readFiles.length : 0;
    const usage = compactionUsage(entry.usage);
    rows.push({
      source: 'stored' as const,
      timestamp: Date.parse(entry.timestamp),
      id: entry.id,
      summaryTokens: projectionCost(entry.summary, modelId),
      tokensBefore: entry.tokensBefore,
      firstKeptEntryId: entry.firstKeptEntryId,
      modifiedFiles,
      readFiles,
      ...(segments !== undefined && { segments }),
      ...(usage && { usage }),
      ...(lineage.has(entry.id) && { lineage: lineage.get(entry.id) }),
      audit: audit.summary,
      ...(audit.issues.length && {
        issues: audit.issues.slice(0, 12),
      }),
    });
  }
  return rows;
}

export function compactionReport(input: CompactionReportInput) {
  const live = input.diagnostics?.entries() ?? [];
  const rows = [
    ...live.map((entry) => ({
      source: 'attempt' as const,
      timestamp: entry.startedAt,
      id: entry.id,
      reason: entry.reason,
      outcome: entry.outcome,
      ...(entry.model && { model: entry.model }),
      ...(entry.targetModel && { targetModel: entry.targetModel }),
      ...(entry.durationMs !== undefined && { durationMs: entry.durationMs }),
      ...(entry.beforeTokens !== undefined && { tokensBefore: entry.beforeTokens }),
      ...(entry.afterTokens !== undefined && { tokensAfter: entry.afterTokens }),
      ...(entry.savedTokens !== undefined && { savedTokens: entry.savedTokens }),
      ...(entry.reductionPercent !== undefined && { reductionPercent: entry.reductionPercent }),
      ...(entry.segments !== undefined && { segments: entry.segments }),
      ...(entry.usage && { usage: entry.usage }),
      ...(entry.failureCode && { failureCode: entry.failureCode }),
      ...(entry.audit && { audit: entry.audit }),
    })),
    ...storedRows(input.branch, input.modelId, input.window),
  ].sort((left, right) => right.timestamp - left.timestamp);
  const stored = rows.filter((row) => row.source === 'stored');
  const lineage = compactionLineage(input.branch).summary;
  const auditCodes: Record<string, number> = {};
  let validAudits = 0;
  let invalidAudits = 0;
  let storedTokensBefore = 0;
  let storedSummaryTokens = 0;
  for (const row of rows) {
    if ('audit' in row && row.audit) {
      if (row.audit.valid) validAudits++;
      else invalidAudits++;
      for (const [code, count] of Object.entries(row.audit.codes))
        auditCodes[code] = (auditCodes[code] ?? 0) + count;
    }
    if (row.source === 'stored') {
      storedTokensBefore += row.tokensBefore;
      storedSummaryTokens += row.summaryTokens;
    }
  }
  const liveSummary = input.diagnostics?.summary() ?? { attempts: 0 };
  const usage = summarizeCompactionUsage(
    rows.map((row) => ('usage' in row ? row.usage : undefined)),
  );
  return {
    rows,
    summary: {
      storedCompactions: stored.length,
      ...(stored.length > 0 && { storedTokensBefore, storedSummaryTokens }),
      ...(validAudits + invalidAudits > 0 && { validAudits, invalidAudits }),
      ...(Object.keys(auditCodes).length > 0 && { auditCodes }),
      ...(stored.length > 0 && { lineage }),
      ...(usage && { usage }),
      ...(liveSummary.attempts > 0 && { live: liveSummary }),
    },
  };
}
