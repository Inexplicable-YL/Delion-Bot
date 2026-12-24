import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { compactionLineage } from '../../../../src/core/agent/context/compaction-lineage';

const branch = [
  { type: 'message', id: 'm1', timestamp: '2026-01-01T00:00:00.000Z' },
  { type: 'message', id: 'm2', timestamp: '2026-01-01T00:00:01.000Z' },
  {
    type: 'compaction',
    id: 'c1',
    timestamp: '2026-01-01T00:00:02.000Z',
    summary: 'first summary',
    tokensBefore: 1000,
    firstKeptEntryId: 'm2',
    details: {
      modifiedFiles: ['a.ts'],
      readFiles: ['r1.ts', 'r2.ts'],
      segments: [{ summary: 'segment', request: 'req' }],
    },
  },
  { type: 'message', id: 'm3', timestamp: '2026-01-01T00:00:03.000Z' },
  {
    type: 'compaction',
    id: 'c2',
    timestamp: '2026-01-01T00:00:04.000Z',
    summary: 'second summary',
    tokensBefore: 2000,
    firstKeptEntryId: 'm3',
    details: {
      trim: { request: 'latest' },
      modifiedFiles: ['a.ts', 'b.ts'],
      readFiles: ['r2.ts', 'r3.ts'],
    },
  },
  {
    type: 'compaction',
    id: 'c3',
    timestamp: '2026-01-01T00:00:05.000Z',
    summary: 'third summary',
    tokensBefore: 500,
    firstKeptEntryId: 'missing',
    details: { modifiedFiles: ['a.ts'] },
  },
] as unknown as SessionEntry[];

describe('compaction lineage', () => {
  it('tracks chain links, retained entries, and file evidence across compactions', () => {
    const lineage = compactionLineage(branch);
    expect(lineage.rows.map((row) => row.id)).toEqual(['c1', 'c2', 'c3']);
    expect(lineage.rows[0]).toMatchObject({
      firstKeptPresent: true,
      compactedEntries: 1,
      segments: 1,
      trim: false,
      newModifiedFiles: 1,
      carriedModifiedFiles: 0,
      newReadFiles: 2,
      carriedReadFiles: 0,
    });
    expect(lineage.rows[1]).toMatchObject({
      previousId: 'c1',
      firstKeptPresent: true,
      trim: true,
      segments: 0,
      compactedEntries: 0,
      retainedEntries: 2,
      newModifiedFiles: 1,
      carriedModifiedFiles: 1,
      newReadFiles: 1,
      carriedReadFiles: 1,
      droppedReadFiles: 1,
    });
    expect(lineage.rows[2]).toMatchObject({
      previousId: 'c2',
      firstKeptPresent: false,
      carriedModifiedFiles: 1,
      droppedReadFiles: 2,
    });
    expect(lineage.summary).toEqual({
      compactions: 3,
      trims: 1,
      missingKeptEntries: 1,
      totalCompactedEntries: 1,
      totalNewModifiedFiles: 2,
      totalCarriedModifiedFiles: 2,
      totalNewReadFiles: 3,
      totalCarriedReadFiles: 1,
      totalDroppedReadFiles: 3,
    });
    expect(JSON.stringify(lineage)).not.toContain('first summary');
  });
});
