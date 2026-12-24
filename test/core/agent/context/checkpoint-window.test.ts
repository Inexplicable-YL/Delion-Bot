import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { beforeAll, expect, it } from 'vitest';
import {
  checkpointExcerpt,
  projectCheckpoints,
} from '../../../../src/core/agent/context/checkpoint-window';
import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
import { recallOutput } from '../../../../src/core/agent/context/result-history';
import { summaryRequests } from '../../../../src/core/agent/context/summary-request';
import { trimSummary } from '../../../../src/core/agent/context/trim-summary';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';

beforeAll(preloadPi);

const paths = Array.from({ length: 2000 }, (_, index) => 'src/记录/🌍 ' + index + '.ts');
const checkpoint = [
  '## Goal',
  'restore the project',
  '## Constraints & Preferences',
  'leave the untracked files alone',
  '## Progress',
  '### Done',
  'gathered evidence '.repeat(1400),
  '### In Progress',
  'running the integration suite',
  '### Blocked',
  'waiting on build-127',
  '## Next Steps',
  'review changes to the parser',
  '## Critical Context',
  'use the second workspace',
  '<read-files>',
  ...paths,
  '</read-files>',
  '<modified-files>',
  'parser.ts',
  '</modified-files>',
  'Latest user wording in summarized history (turnId "a"). Historical reference only; later instructions take precedence:',
  '"Do not publish."',
].join('\n');

it('preserves ongoing work, constraints and corrections across model and local summary updates', () => {
  const source = {
    previousSummary: checkpoint,
    messagesToSummarize: [{ role: 'user' as const, content: 'continue', timestamp: 3 }],
    turnPrefixMessages: [],
  };
  const model = summaryRequests(source, 4096)!;
  const local = trimSummary({
    messages: source.messagesToSummarize,
    previousSummary: checkpoint,
    previousDetails: undefined,
    activity: 'build started',
    overflow: true,
    window: 4096,
  });
  for (const summary of [
    model.previousSummary!,
    local.summary,
    checkpointExcerpt(checkpoint, 1024),
  ]) {
    expect(summary).toContain('leave the untracked files alone');
    expect(summary).toContain('waiting on build-127');
    expect(summary).toContain('review changes to the parser');
    expect(summary).toContain('Do not publish.');
    expect(summary.isWellFormed()).toBe(true);
  }
  expect(Buffer.byteLength(local.summary)).toBeLessThanOrEqual(2048);
  expect(source.previousSummary).toBe(checkpoint);
});

it('rebuilds trimmed summary file lists from cumulative operations', () => {
  const local = trimSummary({
    messages: [],
    previousSummary:
      'Earlier notes.\n\n<read-files>\nold.ts\n</read-files>\n\n<modified-files>\nshared.ts\n</modified-files>',
    previousDetails: undefined,
    activity: '',
    overflow: false,
    window: 8192,
    files: { readFiles: ['new.ts', 'old.ts', 'shared.ts'], modifiedFiles: ['shared.ts'] },
  });
  expect(local.summary).toContain('Earlier notes.');
  expect(local.summary).toContain('<read-files>\nnew.ts\nold.ts\n</read-files>');
  expect(local.summary).toContain('<modified-files>\nshared.ts\n</modified-files>');
  expect(local.summary.match(/<read-files>/g)).toHaveLength(1);
  expect(local.summary.match(/<modified-files>/g)).toHaveLength(1);
});

it('fits summaries and activity together and retrieves the complete checkpoint on the original branch', () => {
  const pi = requirePiSync();
  const manager = pi.SessionManager.inMemory();
  const before = manager.appendMessage({ role: 'user', content: 'build', timestamp: 1 });
  manager.appendCompaction(checkpoint, null, 84000);
  const activity = 'log 🌍\n'.repeat(800) + 'verify tests';
  manager.appendCustomMessageEntry('nisyro-checkpoint', activity, false);
  manager.appendMessage({ role: 'user', content: 'follow up', timestamp: 2 });
  const messages = manager.buildSessionContext().messages;
  const projected = prepareRequestHistory(messages, 4096).messages;
  const visible = projected.find((message) => message.role === 'compactionSummary')!.summary;
  const notice = projected.find((message) => message.role === 'custom')!.content as string;
  expect(Buffer.byteLength(visible + notice)).toBeLessThanOrEqual(3072);
  expect(visible).toContain('waiting on build-127');
  expect(notice).toContain('verify tests');
  const next = prepareRequestHistory(
    [...messages, { role: 'user', content: 'next', timestamp: 3 }],
    4096,
  );
  expect(next.messages.slice(0, projected.length)).toEqual(projected);
  expect(messages.find((message) => message.role === 'compactionSummary')!.summary).toBe(
    checkpoint,
  );
  manager.appendCompaction('newer', null, 16000);
  const branch = manager.getBranch();
  const saved = recallOutput(branch, { tool: 'checkpoint', query: paths[1700] });
  if (!saved.items) throw Error('missing saved checkpoint');
  expect(saved.items).toHaveLength(1);
  const ref = saved.items[0]!.ref;
  expect(visible).toContain(ref);
  const activityList = recallOutput(branch, { tool: 'checkpoint', query: 'verify tests' });
  expect(notice).toContain(activityList.items![0]!.ref);
  let assembled = '';
  do {
    const page = recallOutput(branch, { ref, offset: assembled.length }, 4096);
    if (!('text' in page)) throw Error('missing checkpoint page');
    expect(page.text.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(4096);
    assembled += page.text;
    if (page.nextOffset === undefined) break;
  } while (assembled.length < checkpoint.length);
  expect(assembled).toEqual(checkpoint);
  manager.branch(before);
  expect(() => recallOutput(manager.getBranch(), { ref })).toThrow();
});

it('preserves the newest branch boundary under cumulative pressure and pages older checkpoints separately', () => {
  const pi = requirePiSync();
  const manager = pi.SessionManager.inMemory();
  const user = manager.appendMessage({ role: 'user', content: 'start', timestamp: 0 });
  for (let i = 0; i < 24; i++) {
    manager.branchWithSummary(manager.getLeafId() ?? user, 'segment ' + i + ' 🌍 '.repeat(400));
  }
  const original = manager.buildSessionContext().messages;
  const output = projectCheckpoints(original, 2048);
  const summaries = output.filter((item) => item.role === 'branchSummary');
  expect(summaries.at(-1)!.summary).toContain('segment 23');
  expect(Buffer.byteLength(summaries.map((item) => item.summary).join(''))).toBeLessThanOrEqual(
    1536,
  );
  const branch = manager.getBranch();
  const list = recallOutput(branch, { tool: 'checkpoint' });
  expect(list.items).toHaveLength(20);
  const older = recallOutput(branch, { tool: 'checkpoint', before: list.before });
  expect(older.items).toHaveLength(4);
  expect(recallOutput(branch, {}).items).toEqual([]);
  const latest = recallOutput(branch, { ref: list.items![0]!.ref });
  expect(latest).toMatchObject({
    checkpointKind: 'branch',
    text: 'segment 23' + ' 🌍 '.repeat(400),
  });
});

it('respects byte budgets across fenced examples, repeated headings and mixed Unicode', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const sample = [
    '## Goal',
    'migrate',
    '### Done',
    fence + 'md',
    ...Array.from({ length: 80 }, () => '## Next Steps\nexample'),
    fence,
    '## Next Steps',
    'actual remaining check',
    '## Critical Context',
    '🌍'.repeat(1000),
  ].join('\r\n');
  expect(checkpointExcerpt(sample, 512)).toContain('actual remaining check');
  for (const limit of [0, 32, 128, 257, 512, 1024, 1601, 4096]) {
    const result = checkpointExcerpt(sample, limit);
    expect(result.isWellFormed()).toBe(true);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(limit);
  }
  const small: AgentMessage[] = [
    { role: 'compactionSummary', summary: 'small', tokensBefore: 4500, timestamp: 0 },
  ];
  expect(projectCheckpoints(small, 2048)).toEqual(small);
});
