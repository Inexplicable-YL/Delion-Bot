import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import { beforeAll, expect, it } from 'vitest';
import { planCompaction } from '../../../../src/core/agent/context/compaction-plan';
import { summaryFilesCheck } from '../../../../src/core/agent/context/summary-fidelity';
import { preloadPi } from '../../../../src/core/agent/session/store';

beforeAll(preloadPi);

it('normalizes emergency handoff file lists with previous summary files', async () => {
  const call = (id: string, name: string, path: string): AgentMessage =>
    ({
      role: 'assistant',
      content: [{ type: 'toolCall', id, name, arguments: { path } }],
      timestamp: 1,
    }) as never as AgentMessage;
  const result = (id: string, name: string): AgentMessage =>
    ({
      role: 'toolResult',
      toolCallId: id,
      toolName: name,
      content: [],
      isError: false,
      timestamp: 2,
    }) as AgentMessage;
  const messages = [
    call('read-1', 'read', 'old.ts'),
    result('read-1', 'read'),
    call('write-1', 'write', 'shared.ts'),
    result('write-1', 'write'),
    call('delete-1', 'delete', 'gone.ts'),
    result('delete-1', 'delete'),
    { role: 'user', content: 'continue', timestamp: 3 } as AgentMessage,
  ];
  const event: SessionBeforeCompactEvent = {
    type: 'session_before_compact',
    willRetry: false,
    reason: 'overflow',
    signal: new AbortController().signal,
    branchEntries: [],
    preparation: {
      messagesToSummarize: messages,
      turnPrefixMessages: [],
      previousSummary:
        'Earlier notes.\n\n<read-files>\nlegacy.ts\n</read-files>\n\n<modified-files>\ngone.ts\nm.ts\n</modified-files>',
      isSplitTurn: false,
      settings: { enabled: true, reserveTokens: 2048, keepRecentTokens: 1024 },
      firstKeptEntryId: '',
      tokensBefore: 9000,
      fileOps: { read: new Set(['shared.ts']), edited: new Set(), written: new Set() },
    },
  };
  const plan = await planCompaction(
    event,
    { id: 'test', provider: 'local', contextWindow: 8192, maxTokens: 2048 },
    () => 1,
  );
  if (plan.kind !== 'trim') throw Error('missing emergency handoff');
  expect(plan.compaction.details.readFiles).toEqual(['legacy.ts', 'old.ts']);
  expect(plan.compaction.details.modifiedFiles).toEqual(['m.ts', 'shared.ts']);
  expect(plan.compaction.summary).toContain('Earlier notes.');
  expect(plan.compaction.summary).toContain('<read-files>\nlegacy.ts\nold.ts\n</read-files>');
  expect(plan.compaction.summary).toContain('<modified-files>\nm.ts\nshared.ts\n</modified-files>');
  expect(plan.compaction.summary.match(/<read-files>/g)).toHaveLength(1);
  expect(summaryFilesCheck(plan.compaction.summary, plan.compaction.details).discrepancies).toEqual(
    [],
  );
});
