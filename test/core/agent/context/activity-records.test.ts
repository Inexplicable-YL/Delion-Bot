import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionBeforeCompactEvent, SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { earlierActivity } from '../../../../src/core/agent/context/activity-records';
import { activityCheckpoint } from '../../../../src/core/agent/context/checkpoint';
import { planCompaction } from '../../../../src/core/agent/context/compaction-plan';
import { recallOutput, resultRef } from '../../../../src/core/agent/context/result-history';
import { encodeMeta } from '../../../../src/core/agent/session/message-input';

const user = (turnId: string): AgentMessage => ({
  role: 'user',
  timestamp: 1,
  content: encodeMeta({ turnId, body: 'verify' }) + 'verify',
});
const assistant = {
  role: 'assistant',
  api: 'openai-completions',
  provider: 'local',
  model: 'test',
  timestamp: 1,
  stopReason: 'toolUse',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
} as const;
const command = (id: string, exitCode: number) => ({
  role: 'toolResult' as const,
  toolName: 'command',
  toolCallId: id,
  timestamp: 2,
  isError: false,
  details: { command: { exitCode } },
  content: [{ type: 'text' as const, text: 'private build log' }],
});
const entry = (id: string, message: AgentMessage): SessionEntry => ({
  type: 'message',
  id,
  parentId: null,
  timestamp: '2026-01-01',
  message,
});
const prior = {
  type: 'compaction',
  id: 'previous',
  firstKeptEntryId: 'resume',
  summary: 'paraphrased',
  tokensBefore: 8000,
  parentId: null,
  timestamp: '2026-01-01',
} as const;

it('keeps a recoverable nonzero exit across a second tool-only compaction under pressure', async () => {
  const check = command('build', 23);
  const current = Array.from({ length: 20 }, (_, i) => command('ok' + i, 0));
  const branch = [
    entry('request', user('active')),
    entry('failed', check),
    entry('resume', current[0]!),
    prior,
    ...current.slice(1).map((m, i) => entry('event-' + i, m)),
    entry('live', user('next')),
  ];
  const event = {
    reason: 'overflow',
    signal: new AbortController().signal,
    branchEntries: branch,
    preparation: {
      messagesToSummarize: current,
      turnPrefixMessages: [],
      previousSummary: prior.summary,
      settings: { reserveTokens: 1024 },
      firstKeptEntryId: 'live',
      tokensBefore: 2000,
      fileOps: { read: new Set(), edited: new Set(), written: new Set() },
    },
  } as unknown as SessionBeforeCompactEvent;
  const result = await planCompaction(event, { contextWindow: 2048, maxTokens: 1024 }, () => 1);
  if (result.kind !== 'trim') throw Error('missing local recovery');
  const { trim } = result.compaction.details;
  expect(Buffer.byteLength(trim.activity)).toBeLessThanOrEqual(128);
  expect(trim.activity).toContain(resultRef(check));
  expect(result.compaction.summary).not.toContain('private build log');
  expect(recallOutput(branch, { ref: resultRef(check) })).toMatchObject({
    text: 'private build log',
  });
});

it('does not recover earlier tool activity across edits, branch changes or a new user turn', () => {
  const branch = [
    entry('request', user('active')),
    entry('build', command('build', 3)),
    entry('resume', command('again', 0)),
    prior,
  ];
  expect(earlierActivity(branch, prior, [user('active')])).toHaveLength(1);
  expect(earlierActivity(branch, prior, [user('other')])).toEqual([]);
  for (const type of ['context_edit', 'branch_summary']) {
    const edited = [...branch, { type }] as SessionEntry[];
    expect(earlierActivity(edited, prior, [])).toEqual([]);
  }
});

it('preserves unknown effects and successful edits without replaying old file changes', () => {
  const calls: AgentMessage = {
    ...assistant,
    content: [
      { type: 'toolCall', name: 'write', id: 'lost', arguments: { path: 'pending.md' } },
      { type: 'toolCall', name: 'edit', id: 'edited', arguments: { path: 'done.md' } },
    ],
  };
  const earlier = [
    calls,
    { ...command('lost', 0), toolName: 'write', isError: true, details: { outcomeUnknown: true } },
    { ...command('edited', 0), toolName: 'edit' },
  ];
  const current = Array.from({ length: 18 }, (_, i) => command('ok-' + i, 0));
  const evidence = activityCheckpoint(current, earlier, 250);
  expect(evidence.text).toContain('pending.md');
  expect(evidence.text).toContain('done.md');
  expect(evidence.changes.size).toBe(0);
  expect(Buffer.byteLength(evidence.text)).toBeLessThanOrEqual(250);
});

it('charges UTF-8 bytes for complete records and retains a whole failure when large paths compete', () => {
  const path = String.fromCodePoint(0x1f30d).repeat(50);
  const read: AgentMessage = {
    ...assistant,
    content: [{ type: 'toolCall', name: 'read', id: 'file', arguments: { path } }],
  };
  const error = command('tests', 9);
  const result = activityCheckpoint(
    [error, read, { ...command('file', 0), toolName: 'read' }],
    [],
    128,
  );
  expect(result.text).toContain(resultRef(error));
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(128);
  expect(result.changes.get(path)).toBe('read');
});
