import { createHash } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';

const detailsSchema = z.object({
  trim: z.unknown().optional(),
  modifiedFiles: z.array(z.string()).optional(),
  readFiles: z.array(z.string()).optional(),
  segments: z.array(z.object({ summary: z.string(), request: z.string() })).optional(),
});

export interface CompactionLineageRow {
  id: string;
  timestamp: number;
  previousId?: string;
  tokensBefore: number;
  summaryDigest: string;
  summaryLength: number;
  trim: boolean;
  segments: number;
  firstKeptEntryId: string;
  firstKeptPresent: boolean;
  compactedEntries: number;
  retainedEntries: number;
  modifiedFiles: number;
  readFiles: number;
  newModifiedFiles: number;
  carriedModifiedFiles: number;
  newReadFiles: number;
  carriedReadFiles: number;
  droppedReadFiles: number;
}

export interface CompactionLineageSummary {
  compactions: number;
  trims: number;
  missingKeptEntries: number;
  totalCompactedEntries: number;
  totalNewModifiedFiles: number;
  totalCarriedModifiedFiles: number;
  totalNewReadFiles: number;
  totalCarriedReadFiles: number;
  totalDroppedReadFiles: number;
}

export interface CompactionLineage {
  rows: CompactionLineageRow[];
  summary: CompactionLineageSummary;
}

function summaryDigest(summary: string) {
  return createHash('sha256').update(summary).digest('base64');
}

function parseDetails(details: unknown) {
  const parsed = detailsSchema.safeParse(details);
  if (!parsed.success)
    return { trim: false, segments: 0, modifiedFiles: [] as string[], readFiles: [] as string[] };
  return {
    trim: parsed.data.trim !== undefined,
    segments: parsed.data.segments?.length ?? 0,
    modifiedFiles: parsed.data.modifiedFiles ?? [],
    readFiles: parsed.data.readFiles ?? [],
  };
}

export function compactionLineage(branch: readonly SessionEntry[]): CompactionLineage {
  const positions = new Map<string, number>();
  for (const [index, entry] of branch.entries()) {
    if (entry.id) positions.set(entry.id, index);
  }
  const compactionIndices: number[] = [];
  for (const [index, entry] of branch.entries())
    if (entry.type === 'compaction') compactionIndices.push(index);
  const rows: CompactionLineageRow[] = [];
  let previousModified = new Set<string>();
  let previousRead = new Set<string>();
  let previousId: string | undefined;
  for (const [order, index] of compactionIndices.entries()) {
    const entry = branch[index]!;
    if (entry.type !== 'compaction') continue;
    const parsed = parseDetails('details' in entry ? entry.details : undefined);
    const modified = new Set(parsed.modifiedFiles);
    const read = new Set(parsed.readFiles);
    const carriedModified = [...modified].filter((path) => previousModified.has(path)).length;
    const newModifiedFiles = modified.size - carriedModified;
    const carriedRead = [...read].filter((path) => previousRead.has(path)).length;
    const newReadFiles = read.size - carriedRead;
    const droppedRead = [...previousRead].filter(
      (path) => !read.has(path) && !modified.has(path),
    ).length;
    const keptPosition = positions.get(entry.firstKeptEntryId);
    const nextCompaction = compactionIndices[order + 1];
    const previousCompaction = compactionIndices[order - 1];
    const retainedEntries =
      keptPosition === undefined
        ? 0
        : nextCompaction !== undefined
          ? Math.max(0, nextCompaction - keptPosition)
          : Math.max(0, branch.length - keptPosition);
    const compactedEntries =
      keptPosition === undefined
        ? 0
        : Math.max(
            0,
            keptPosition - (previousCompaction === undefined ? 0 : previousCompaction + 1),
          );
    rows.push({
      id: entry.id,
      timestamp: Date.parse(entry.timestamp),
      ...(previousId && { previousId }),
      tokensBefore: entry.tokensBefore,
      summaryDigest: summaryDigest(entry.summary),
      summaryLength: entry.summary.length,
      trim: parsed.trim,
      segments: parsed.segments,
      firstKeptEntryId: entry.firstKeptEntryId,
      firstKeptPresent: keptPosition !== undefined,
      compactedEntries,
      retainedEntries,
      modifiedFiles: modified.size,
      readFiles: read.size,
      newModifiedFiles,
      carriedModifiedFiles: carriedModified,
      newReadFiles,
      carriedReadFiles: carriedRead,
      droppedReadFiles: droppedRead,
    });
    previousModified = modified;
    previousRead = read;
    previousId = entry.id;
  }
  return {
    rows,
    summary: {
      compactions: rows.length,
      trims: rows.filter((row) => row.trim).length,
      missingKeptEntries: rows.filter((row) => !row.firstKeptPresent).length,
      totalCompactedEntries: rows.reduce((sum, row) => sum + row.compactedEntries, 0),
      totalNewModifiedFiles: rows.reduce((sum, row) => sum + row.newModifiedFiles, 0),
      totalCarriedModifiedFiles: rows.reduce((sum, row) => sum + row.carriedModifiedFiles, 0),
      totalNewReadFiles: rows.reduce((sum, row) => sum + row.newReadFiles, 0),
      totalCarriedReadFiles: rows.reduce((sum, row) => sum + row.carriedReadFiles, 0),
      totalDroppedReadFiles: rows.reduce((sum, row) => sum + row.droppedReadFiles, 0),
    },
  };
}
