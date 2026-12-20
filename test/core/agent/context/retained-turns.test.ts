import { expect, it } from 'vitest';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';
import { planCompaction } from '../../../../src/core/agent/context/compaction-plan';
import type { SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const user = (content: string, timestamp: number) => ({
  role: 'user' as const,
  content,
  timestamp,
});

it('moves an oversized retained exchange into the checkpoint and replays the complete recent turn after overflow', async () => {
  await preloadPi();
  const pi = requirePiSync();
  const manager = pi.SessionManager.inMemory();
  const first = user('Review the files', 1);
  manager.appendMessage(first);
  const call: AgentMessage = {
    role: 'assistant',
    provider: 'local',
    api: 'openai-completions',
    model: 'test',
    timestamp: 2,
    stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: 'read-call', name: 'read', arguments: { path: 'a.ts' } }],
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const cut = manager.appendMessage(call);
  const output = {
    role: 'toolResult' as const,
    toolName: 'read',
    toolCallId: 'read-call',
    timestamp: 3,
    isError: false,
    content: [{ type: 'text' as const, text: '\u5b57'.repeat(1800) }],
  };
  manager.appendMessage(output);
  const latest = user('Check only the public API', 4);
  const keep = manager.appendMessage(latest);
  const preparation: SessionBeforeCompactEvent['preparation'] = {
    settings: { enabled: true, keepRecentTokens: 1024, reserveTokens: 4096 },
    firstKeptEntryId: cut,
    tokensBefore: 9000,
    messagesToSummarize: [],
    turnPrefixMessages: [first],
    isSplitTurn: true,
    fileOps: { read: new Set(), written: new Set(), edited: new Set() },
  };
  const result = await planCompaction(
    {
      type: 'session_before_compact',
      reason: 'overflow',
      willRetry: true,
      signal: new AbortController().signal,
      preparation,
      branchEntries: manager.getBranch(),
    },
    { id: 'test', provider: 'local', contextWindow: 16384, maxTokens: 4096 },
    pi.estimateTokens,
  );
  if (result.kind !== 'trim') throw Error('expected local recovery');
  const { summary, firstKeptEntryId, tokensBefore, details } = result.compaction;
  expect(firstKeptEntryId).toBe(keep);
  expect(details.readFiles).toContain('a.ts');
  expect(preparation.messagesToSummarize).toEqual([first, call, output]);
  manager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, true);
  expect(manager.buildSessionContext().messages).toEqual([
    expect.objectContaining({ role: 'compactionSummary' }),
    latest,
  ]);
  expect(manager.getEntry(cut)).toMatchObject({ message: call });
});
