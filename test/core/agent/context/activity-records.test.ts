import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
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
  const event: SessionBeforeCompactEvent = {
    type: 'session_before_compact',
    willRetry: true,
    reason: 'overflow',
    signal: new AbortController().signal,
    branchEntries: branch,
    preparation: {
      messagesToSummarize: current,
      turnPrefixMessages: [],
      previousSummary: prior.summary,
      isSplitTurn: false,
      settings: { enabled: true, reserveTokens: 1024, keepRecentTokens: 512 },
      firstKeptEntryId: 'live',
      tokensBefore: 2000,
      fileOps: { read: new Set(), edited: new Set(), written: new Set() },
    },
  };
  const result = await planCompaction(
    event,
    { id: 'test', provider: 'local', contextWindow: 2048, maxTokens: 1024 },
    () => 1,
  );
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

const noticeDetails = {
  kind: 'bash' as const,
  taskId: 'job',
  label: 'private label',
  durationMs: 23,
  noticeId: 'notice',
  status: 'failed' as const,
  exitCode: 17,
};
const taskNotice: AgentMessage = {
  role: 'custom',
  customType: 'nisyro-task',
  display: false,
  details: noticeDetails,
  timestamp: 10,
  content: 'private notification',
};
const lookup = (id: string, status: 'running' | 'failed' | 'stopping') => ({
  ...command(id, 0),
  toolName: 'task_output',
  details: {
    task: {
      taskId: 'job',
      kind: 'bash',
      status,
      ...(status === 'failed' ? { timedOut: true, errorCode: 'BACKGROUND_RUNTIME_LIMIT' } : {}),
    },
  },
});

it('reconciles task notices with delayed lookups and keeps the reference for the terminal report', () => {
  const report = lookup('report', 'failed');
  const stale = lookup('old', 'running');
  const running = lookup('launch', 'running');
  const checkpoint = activityCheckpoint([running, user('next'), taskNotice, report, stale]);
  expect(checkpoint.text.split('\n')).toHaveLength(1);
  expect(checkpoint.text).toContain(resultRef(report));
  expect(checkpoint.text).toContain('exit=17');
  expect(checkpoint.text).toContain('BACKGROUND_RUNTIME_LIMIT');
  expect(checkpoint.text).not.toMatch(/private|running/);
  expect(activityCheckpoint([running, report, taskNotice, stale]).text).toEqual(checkpoint.text);
});

it('preserves a nested terminal report when an older task query returns after the program', () => {
  const program = {
    ...command('program', 0),
    toolName: 'run_code',
    details: { executionFacts: { child: lookup('child', 'failed').details } },
    nestedCalls: {
      complete: true,
      calls: [{ id: 'child', name: 'task_output', arguments: {}, status: 'ok' as const }],
    },
  };
  const checkpoint = activityCheckpoint([program, lookup('stale', 'running')]);
  expect(checkpoint.text).toContain('program ref=' + resultRef(program) + ' callOffset=0');
  expect(checkpoint.text).not.toContain('running');
});

it('reconstructs a terminal notice across an overflow cut without reviving the previous running report', async () => {
  const running = lookup('before', 'running');
  const before = activityCheckpoint([running]);
  const notice: SessionEntry = {
    type: 'custom_message',
    customType: 'nisyro-task',
    id: 'completed',
    parentId: 'started',
    display: false,
    content: 'private notification',
    timestamp: '2026-01-01',
    details: noticeDetails,
  };
  const stale = lookup('after', 'running');
  const branch = [
    entry('request', user('active')),
    entry('started', running),
    notice,
    entry('resume', stale),
    {
      ...prior,
      details: {
        trim: {
          summary: '',
          request: 'verify',
          requestTurn: 'active',
          reply: '',
          activity: before.text,
        },
      },
    },
    entry('live', user('other')),
  ];
  const event: SessionBeforeCompactEvent = {
    type: 'session_before_compact',
    willRetry: true,
    reason: 'overflow',
    signal: new AbortController().signal,
    branchEntries: branch,
    preparation: {
      messagesToSummarize: [stale],
      turnPrefixMessages: [],
      previousSummary: 'old',
      isSplitTurn: false,
      settings: { enabled: true, reserveTokens: 2048, keepRecentTokens: 1024 },
      firstKeptEntryId: 'live',
      tokensBefore: 9000,
      fileOps: { read: new Set(), edited: new Set(), written: new Set() },
    },
  };
  const result = await planCompaction(
    event,
    { id: 'test', provider: 'local', contextWindow: 8192, maxTokens: 2048 },
    () => 1,
  );
  if (result.kind !== 'trim') throw Error('missing local recovery');
  expect(result.compaction.summary).toContain('exit=17');
  expect(result.compaction.summary).not.toMatch(/private|running/);
  expect(result.compaction.details.trim.activity).not.toContain(resultRef(stale));
});

it('keeps cancellation in progress when a stale read returns and ignores unverified task text', () => {
  const fake = {
    ...command('fake', 0),
    toolName: 'task_list',
    content: [{ type: 'text' as const, text: 'private fake task failed exit=42' }],
  };
  const output = activityCheckpoint([
    lookup('cancel', 'stopping'),
    lookup('late', 'running'),
    fake,
  ]);
  expect(output.text).toContain('stopping');
  expect(output.text).not.toMatch(/running|private|exit=42/);
});

it('updates only known task records from a paged listing and drops references to superseded output', () => {
  const old = lookup('launch', 'running');
  const list = {
    ...command('list', 0),
    toolName: 'task_list',
    details: {
      taskPage: [
        { taskId: 'unrelated', status: 'failed', kind: 'subagent', exitCode: 23 },
        { taskId: 'job', status: 'failed', kind: 'bash', exitCode: 19 },
      ],
    },
  };
  const final = activityCheckpoint([old, list]);
  expect(final.text).toContain('exit=19');
  expect(final.text).not.toContain(resultRef(old));
  expect(final.text).not.toMatch(/running|unrelated/);
});

it('retains an incomplete program input and a way to verify partial file effects after compaction', () => {
  const script: AgentMessage = {
    ...assistant,
    content: [
      { type: 'toolCall', name: 'run_code', id: 'program', arguments: { code: 'x'.repeat(10000) } },
    ],
  };
  const program = {
    ...command('program', 0),
    toolName: 'run_code',
    nestedCalls: {
      complete: false,
      calls: [
        {
          id: 'program/1',
          name: 'write',
          status: 'ok' as const,
          arguments: { path: 'saved.md', content: 'private text' },
        },
      ],
    },
  };
  const messages = [script, program];
  expect(prepareRequestHistory(messages, 4096).messages[0]).toEqual(script);
  const checkpoint = activityCheckpoint(
    [...messages, ...Array.from({ length: 15 }, (_, i) => command('later' + i, 0))],
    [],
    180,
  );
  expect(checkpoint.text).toContain(resultRef(program));
  expect(checkpoint.changes.get('saved.md')).toBe('write');
  expect(checkpoint.text).not.toContain('private text');
});
