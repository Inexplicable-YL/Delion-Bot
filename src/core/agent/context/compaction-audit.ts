import { channel } from 'node:diagnostics_channel';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { checkSummaryQuality, type SummaryIssue } from './summary-quality';
import {
  summaryFidelity,
  summaryFidelityCounts,
  summaryFilesCheck,
  type SummaryFidelityCounts,
} from './summary-fidelity';
import { summaryStructure } from './summary-structure';
import { projectionCost } from './text-cost';

export type CompactionAuditCode =
  | 'invalid-tokens'
  | 'no-token-reduction'
  | 'token-overflow'
  | 'empty-summary'
  | 'summary-quality'
  | 'summary-exceeds-window'
  | 'empty-summary-section'
  | 'duplicate-summary-heading'
  | 'unclosed-summary-fence'
  | 'unclosed-file-list'
  | 'duplicate-file-list'
  | 'missing-file-list'
  | 'unexpected-file-list'
  | 'missing-first-kept'
  | 'missing-kept-entry'
  | 'invalid-details'
  | 'duplicate-file'
  | 'empty-file-path'
  | 'file-overlap'
  | 'empty-segment-summary'
  | 'excessive-segments';

export type CompactionAuditSeverity = 'error' | 'warning';

export interface CompactionAuditIssue {
  code: CompactionAuditCode;
  severity: CompactionAuditSeverity;
  detail?: string;
}

export interface CompactionAuditResult {
  valid: boolean;
  issues: readonly CompactionAuditIssue[];
  metrics?: {
    summaryTokens: number;
    summarySections: number;
    tokenReduction?: number;
    reductionPercent?: number;
    segments?: number;
    fidelity?: SummaryFidelityCounts;
  };
  summary: {
    valid: boolean;
    errors: number;
    warnings: number;
    codes: Record<string, number>;
    fidelity?: SummaryFidelityCounts;
  };
}

export interface CompactionAuditInput {
  summary: string;
  details?: unknown;
  beforeTokens?: number;
  afterTokens?: number;
  window?: number;
  modelId?: string;
  firstKeptEntryId?: string;
  entryIds?: ReadonlySet<string>;
  reason?: string;
  sourceMessages?: readonly AgentMessage[];
}

const detailsSchema = z.object({
  modifiedFiles: z.array(z.string()).optional(),
  readFiles: z.array(z.string()).optional(),
  segments: z.array(z.object({ summary: z.string(), request: z.string() })).optional(),
});

const maxSegments = 64;
const summaryWindowShare = 0.5;
const auditChannel = channel('nisyro.agent.context.compaction.audit');

function finiteNonnegative(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function fileIssues(
  label: string,
  paths: readonly string[] | undefined,
  issues: CompactionAuditIssue[],
) {
  if (!paths) return;
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const path of paths) {
    if (!path.trim()) {
      issues.push({ code: 'empty-file-path', severity: 'error', detail: label });
      continue;
    }
    if (seen.has(path)) duplicates.add(path);
    seen.add(path);
  }
  if (duplicates.size)
    issues.push({
      code: 'duplicate-file',
      severity: 'warning',
      detail: `${label}: ${[...duplicates].slice(0, 4).join(', ')}`,
    });
  return seen;
}

function summaryIssueCode(issue: SummaryIssue): CompactionAuditCode {
  return issue === 'empty' ? 'empty-summary' : 'summary-quality';
}

export function auditCompaction(input: CompactionAuditInput): CompactionAuditResult {
  const issues: CompactionAuditIssue[] = [];
  const quality = checkSummaryQuality(input.summary);
  if (!quality.normalized) issues.push({ code: 'empty-summary', severity: 'error' });
  else
    for (const issue of quality.issues)
      issues.push({ code: summaryIssueCode(issue), severity: 'warning', detail: issue });
  const structure = summaryStructure(input.summary);
  if (quality.normalized)
    for (const issue of structure.issues) {
      if (issue.code === 'empty-section')
        issues.push({
          code: 'empty-summary-section',
          severity: 'warning',
          detail: issue.heading,
        });
      else if (issue.code === 'duplicate-heading')
        issues.push({
          code: 'duplicate-summary-heading',
          severity: 'warning',
          detail: issue.heading,
        });
      else issues.push({ code: 'unclosed-summary-fence', severity: 'warning' });
    }
  if (!input.firstKeptEntryId?.trim())
    issues.push({ code: 'missing-first-kept', severity: 'error' });
  else if (input.entryIds && !input.entryIds.has(input.firstKeptEntryId))
    issues.push({
      code: 'missing-kept-entry',
      severity: 'error',
      detail: input.firstKeptEntryId,
    });
  for (const [label, value] of [
    ['beforeTokens', input.beforeTokens],
    ['afterTokens', input.afterTokens],
  ] as const) {
    if (value !== undefined && !finiteNonnegative(value))
      issues.push({ code: 'invalid-tokens', severity: 'error', detail: label });
  }
  let segmentCount: number | undefined;
  let parsedFiles: { readFiles?: string[]; modifiedFiles?: string[] } | undefined;
  if (input.details !== undefined) {
    const parsed = detailsSchema.safeParse(input.details);
    if (!parsed.success) issues.push({ code: 'invalid-details', severity: 'error' });
    else {
      parsedFiles = {
        ...(parsed.data.readFiles && { readFiles: parsed.data.readFiles }),
        ...(parsed.data.modifiedFiles && { modifiedFiles: parsed.data.modifiedFiles }),
      };
      const modified = fileIssues('modifiedFiles', parsed.data.modifiedFiles, issues);
      const read = fileIssues('readFiles', parsed.data.readFiles, issues);
      if (modified && read)
        for (const path of read)
          if (modified.has(path)) {
            issues.push({ code: 'file-overlap', severity: 'warning', detail: path });
            break;
          }
      if (parsed.data.segments) {
        segmentCount = parsed.data.segments.length;
        if (segmentCount > maxSegments)
          issues.push({
            code: 'excessive-segments',
            severity: 'warning',
            detail: String(segmentCount),
          });
        for (const [index, segment] of parsed.data.segments.entries())
          if (!segment.summary.trim())
            issues.push({
              code: 'empty-segment-summary',
              severity: 'error',
              detail: String(index),
            });
      }
    }
  }
  const filesCheck = summaryFilesCheck(input.summary, parsedFiles);
  if (filesCheck.lists.read.unclosed || filesCheck.lists.modified.unclosed)
    issues.push({ code: 'unclosed-file-list', severity: 'warning' });
  const duplicateListPaths =
    filesCheck.lists.read.duplicates + filesCheck.lists.modified.duplicates;
  if (duplicateListPaths > 0)
    issues.push({
      code: 'duplicate-file-list',
      severity: 'warning',
      detail: String(duplicateListPaths),
    });
  for (const item of filesCheck.discrepancies) {
    if (item.missing.length)
      issues.push({
        code: 'missing-file-list',
        severity: 'warning',
        detail: `${item.kind}: ${item.missing.slice(0, 4).join(', ')}`,
      });
    if (item.unexpected.length)
      issues.push({
        code: 'unexpected-file-list',
        severity: 'warning',
        detail: `${item.kind}: ${item.unexpected.slice(0, 4).join(', ')}`,
      });
  }
  if (
    finiteNonnegative(input.beforeTokens) &&
    finiteNonnegative(input.afterTokens) &&
    input.afterTokens! >= input.beforeTokens!
  )
    issues.push({ code: 'no-token-reduction', severity: 'warning' });
  if (
    finiteNonnegative(input.afterTokens) &&
    input.window !== undefined &&
    input.window > 0 &&
    input.afterTokens! > input.window
  )
    issues.push({
      code: 'token-overflow',
      severity: 'error',
      detail: `${input.afterTokens} > ${input.window}`,
    });
  const summaryTokens = projectionCost(input.summary, input.modelId);
  if (
    input.window !== undefined &&
    input.window > 0 &&
    summaryTokens > Math.floor(input.window * summaryWindowShare)
  )
    issues.push({
      code: 'summary-exceeds-window',
      severity: 'warning',
      detail: `${summaryTokens} > ${Math.floor(input.window * summaryWindowShare)}`,
    });
  const codes: Record<string, number> = {};
  let errors = 0;
  let warnings = 0;
  for (const issue of issues) {
    codes[issue.code] = (codes[issue.code] ?? 0) + 1;
    if (issue.severity === 'error') errors++;
    else warnings++;
  }
  const tokenReduction =
    finiteNonnegative(input.beforeTokens) && finiteNonnegative(input.afterTokens)
      ? input.beforeTokens! - input.afterTokens!
      : undefined;
  const fidelity = input.sourceMessages?.length
    ? summaryFidelityCounts(summaryFidelity(input.sourceMessages, input.summary))
    : undefined;
  return {
    valid: errors === 0,
    issues,
    metrics: {
      summaryTokens,
      summarySections: structure.sections.length,
      ...(tokenReduction !== undefined && { tokenReduction }),
      ...(tokenReduction !== undefined &&
        input.beforeTokens! > 0 && {
          reductionPercent: Math.round((tokenReduction * 1000) / input.beforeTokens!) / 10,
        }),
      ...(segmentCount !== undefined && { segments: segmentCount }),
      ...(fidelity && { fidelity }),
    },
    summary: {
      valid: errors === 0,
      errors,
      warnings,
      codes,
      ...(fidelity && { fidelity }),
    },
  };
}

export function publishCompactionAudit(
  result: CompactionAuditResult,
  context?: { reason?: string },
) {
  if (!auditChannel.hasSubscribers) return;
  try {
    auditChannel.publish({ ...result.summary, ...(context?.reason && { reason: context.reason }) });
  } catch {
    console.error('Could not publish compaction audit diagnostics');
  }
}
