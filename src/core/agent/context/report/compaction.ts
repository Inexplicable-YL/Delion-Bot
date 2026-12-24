import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import {
  compactionUsage,
  summarizeCompactionUsage,
  type CompactionDiagnostics,
} from '../compaction-diagnostics';
import { auditCompaction } from '../compaction-audit';
import { compactionLineage } from '../compaction-lineage';
import type { SummaryFidelityCounts } from '../summary-fidelity';
import { checkSummaryQuality } from '../summary-quality';
import { summaryStructure } from '../summary-structure';
import { projectionCost } from '../text-cost';

export interface CompactionReportInput {
  branch: readonly SessionEntry[];
  diagnostics?: CompactionDiagnostics;
  modelId?: string;
  window?: number;
  estimate?: (message: AgentMessage) => number;
}

function entryMessage(entry: SessionEntry): AgentMessage | undefined {
  if (entry.type === 'message') {
    const message = entry.message;
    if (!message) return;
    return message.role === 'system' && message.content == null
      ? { ...message, content: '' }
      : message;
  }
  if (entry.type !== 'custom_message') return;
  return {
    role: 'custom',
    customType: entry.customType,
    content: entry.content ?? [],
    display: entry.display,
    ...(entry.details !== undefined && { details: entry.details }),
    timestamp: Date.parse(entry.timestamp),
  };
}

function compactedMessages(
  branch: readonly SessionEntry[],
  index: number,
  positions: ReadonlyMap<string, number>,
  previousKept: number,
): AgentMessage[] | undefined {
  const entry = branch[index];
  if (entry?.type !== 'compaction') return;
  const kept = positions.get(entry.firstKeptEntryId);
  if (kept === undefined) return;
  const messages: AgentMessage[] = [];
  for (let cursor = previousKept; cursor < kept; cursor++) {
    const message = entryMessage(branch[cursor]!);
    if (message) messages.push(message);
  }
  return messages;
}

function storedRows(
  branch: readonly SessionEntry[],
  modelId: string | undefined,
  window: number | undefined,
  estimate: CompactionReportInput['estimate'],
) {
  const entryIds = new Set(branch.map((entry) => entry.id).filter(Boolean));
  const positions = new Map<string, number>();
  for (const [index, entry] of branch.entries()) if (entry.id) positions.set(entry.id, index);
  const lineage = new Map(compactionLineage(branch).rows.map((row) => [row.id, row]));
  const rows = [];
  let previousKept = 0;
  for (const [index, entry] of branch.entries()) {
    if (entry.type !== 'compaction') continue;
    const sourceMessages = compactedMessages(branch, index, positions, previousKept);
    const kept = positions.get(entry.firstKeptEntryId);
    if (kept !== undefined) previousKept = kept;
    const audit = auditCompaction({
      summary: entry.summary,
      details: 'details' in entry ? entry.details : undefined,
      beforeTokens: entry.tokensBefore,
      firstKeptEntryId: entry.firstKeptEntryId,
      entryIds,
      modelId,
      ...(window !== undefined && { window }),
      ...(sourceMessages?.length && { sourceMessages }),
    });
    const details = 'details' in entry ? entry.details : undefined;
    const record =
      details && typeof details === 'object' ? (details as Record<string, unknown>) : {};
    const segments = Array.isArray(record.segments) ? record.segments.length : undefined;
    const modifiedFiles = Array.isArray(record.modifiedFiles) ? record.modifiedFiles.length : 0;
    const readFiles = Array.isArray(record.readFiles) ? record.readFiles.length : 0;
    const usage = compactionUsage(entry.usage);
    const structure = summaryStructure(entry.summary);
    const quality = checkSummaryQuality(entry.summary);
    const summaryTokens = projectionCost(entry.summary, modelId);
    let keptTokens: number | undefined;
    if (estimate && kept !== undefined) {
      keptTokens = 0;
      for (let cursor = kept; cursor < index; cursor++) {
        const message = entryMessage(branch[cursor]!);
        if (message) keptTokens += estimate(message);
      }
    }
    const estimatedAfterTokens = keptTokens !== undefined ? summaryTokens + keptTokens : undefined;
    const savedTokens =
      estimatedAfterTokens !== undefined ? entry.tokensBefore - estimatedAfterTokens : undefined;
    rows.push({
      source: 'stored' as const,
      timestamp: Date.parse(entry.timestamp),
      id: entry.id,
      summaryTokens,
      tokensBefore: entry.tokensBefore,
      firstKeptEntryId: entry.firstKeptEntryId,
      modifiedFiles,
      readFiles,
      structure: {
        sections: structure.sections.length,
        lines: structure.lines,
        bullets: structure.bullets,
        checkboxes: structure.checkboxes,
        fences: structure.fences,
        emptySections: structure.sections.filter((section) => section.empty).length,
        issues: structure.issues.length,
      },
      quality: {
        usable: quality.usable,
        issues: quality.issues,
      },
      ...(keptTokens !== undefined && {
        keptTokens,
        estimatedAfterTokens,
        savedTokens,
        ...(entry.tokensBefore > 0 && {
          reductionPercent: Math.round((savedTokens! * 1000) / entry.tokensBefore) / 10,
        }),
      }),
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
    ...storedRows(input.branch, input.modelId, input.window, input.estimate),
  ].sort((left, right) => right.timestamp - left.timestamp);
  const stored = rows.filter((row) => row.source === 'stored');
  const lineage = compactionLineage(input.branch).summary;
  const auditCodes: Record<string, number> = {};
  let validAudits = 0;
  let invalidAudits = 0;
  let storedTokensBefore = 0;
  let storedSummaryTokens = 0;
  let storedKeptTokens = 0;
  let storedAfterSamples = 0;
  let storedEstimatedAfterTokens = 0;
  let storedSavedTokens = 0;
  let storedReductionSamples = 0;
  let storedReductionTotal = 0;
  const fidelity: SummaryFidelityCounts = {
    files: 0,
    mentionedFiles: 0,
    modifiedFiles: 0,
    mentionedModifiedFiles: 0,
    tools: 0,
    mentionedTools: 0,
    issues: 0,
    issuesMentioned: true,
  };
  const structure = {
    sections: 0,
    lines: 0,
    bullets: 0,
    checkboxes: 0,
    fences: 0,
    emptySections: 0,
    issues: 0,
  };
  let structured = 0;
  let storedQuality = 0;
  let usableSummaries = 0;
  const qualityIssues: Record<string, number> = {};
  for (const row of rows) {
    if ('audit' in row && row.audit) {
      if (row.audit.valid) validAudits++;
      else invalidAudits++;
      for (const [code, count] of Object.entries(row.audit.codes))
        auditCodes[code] = (auditCodes[code] ?? 0) + count;
      if (row.audit.fidelity) {
        fidelity.files += row.audit.fidelity.files;
        fidelity.mentionedFiles += row.audit.fidelity.mentionedFiles;
        fidelity.modifiedFiles += row.audit.fidelity.modifiedFiles;
        fidelity.mentionedModifiedFiles += row.audit.fidelity.mentionedModifiedFiles;
        fidelity.tools += row.audit.fidelity.tools;
        fidelity.mentionedTools += row.audit.fidelity.mentionedTools;
        fidelity.issues += row.audit.fidelity.issues;
        fidelity.issuesMentioned &&= row.audit.fidelity.issuesMentioned;
      }
    }
    if (row.source === 'stored') {
      storedTokensBefore += row.tokensBefore;
      storedSummaryTokens += row.summaryTokens;
      if (row.keptTokens !== undefined) {
        storedKeptTokens += row.keptTokens;
        storedAfterSamples++;
        storedEstimatedAfterTokens += row.estimatedAfterTokens!;
        storedSavedTokens += row.savedTokens!;
        if (row.reductionPercent !== undefined) {
          storedReductionSamples++;
          storedReductionTotal += row.reductionPercent;
        }
      }
      structured++;
      storedQuality++;
      if (row.quality.usable) usableSummaries++;
      for (const issue of row.quality.issues)
        qualityIssues[issue] = (qualityIssues[issue] ?? 0) + 1;
      structure.sections += row.structure.sections;
      structure.lines += row.structure.lines;
      structure.bullets += row.structure.bullets;
      structure.checkboxes += row.structure.checkboxes;
      structure.fences += row.structure.fences;
      structure.emptySections += row.structure.emptySections;
      structure.issues += row.structure.issues;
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
      ...(storedAfterSamples > 0 && {
        storedKeptTokens,
        storedEstimatedAfterTokens,
        storedSavedTokens,
        ...(storedReductionSamples > 0 && {
          averageStoredReductionPercent:
            Math.round((storedReductionTotal / storedReductionSamples) * 10) / 10,
        }),
      }),
      ...(validAudits + invalidAudits > 0 && { validAudits, invalidAudits }),
      ...(fidelity.files > 0 && {
        fidelity,
        fileMentionPercent: Math.round((fidelity.mentionedFiles * 100) / fidelity.files),
        ...(fidelity.modifiedFiles > 0 && {
          modifiedMentionPercent: Math.round(
            (fidelity.mentionedModifiedFiles * 100) / fidelity.modifiedFiles,
          ),
        }),
        ...(fidelity.tools > 0 && {
          toolMentionPercent: Math.round((fidelity.mentionedTools * 100) / fidelity.tools),
        }),
      }),
      ...(structured > 0 && { summaryStructure: structure }),
      ...(storedQuality > 0 && {
        summaryQuality: {
          sampled: storedQuality,
          usable: usableSummaries,
          unusable: storedQuality - usableSummaries,
          usablePercent: Math.round((usableSummaries * 100) / storedQuality),
          ...(Object.keys(qualityIssues).length > 0 && { issues: qualityIssues }),
        },
      }),
      ...(Object.keys(auditCodes).length > 0 && { auditCodes }),
      ...(stored.length > 0 && { lineage }),
      ...(usage && { usage }),
      ...(liveSummary.attempts > 0 && { live: liveSummary }),
    },
  };
}
