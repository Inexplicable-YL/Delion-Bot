import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { trimSummary } from '../../../../src/core/agent/context/trim-summary';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
  compactedRequest,
  latestRequest,
  requestEvidence,
  requestExcerpt,
} from '../../../../src/core/agent/context/request-evidence';
import { encodeMeta } from '../../../../src/core/agent/session/message-input';

function user(turnId: string, body: string): AgentMessage {
  return {
    role: 'user',
    timestamp: 1,
    content: encodeMeta({ turnId, body }) + 'private attachment preview ' + body,
  };
}

it('keeps the latest request and its corrections separate from attachment previews and previous turns', () => {
  const evidence = requestEvidence(
    [
      user('old', 'obsolete'),
      user('active', 'update the storage layer'),
      {
        role: 'custom',
        customType: 'notice',
        content: 'private tool notice',
        display: false,
        details: undefined,
        timestamp: 2,
      },
      user('active', 'retain the existing API'),
    ],
    32000,
  );
  expect(evidence).toContain('update the storage layer');
  expect(evidence).toContain('retain the existing API');
  expect(evidence).not.toMatch(/obsolete|private/);
  expect(requestEvidence([user('empty', '')], 32000)).toBe('');
});

it('preserves the opening task and newest corrections within a UTF-8 budget after many updates', () => {
  const updates = [
    'fix parser',
    ...Array.from({ length: 18 }, () => String.fromCodePoint(0x1f30d).repeat(600)),
    'do not deploy',
    'run tests',
  ];
  const excerpt = requestExcerpt(updates, 512);
  expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(512);
  expect(excerpt.isWellFormed()).toBe(true);
  expect(excerpt.startsWith('fix parser')).toBe(true);
  expect(excerpt.endsWith('do not deploy\n\nrun tests')).toBe(true);
});

it('stops reconstructing a turn at a branch summary even when an identifier is reused', () => {
  const split = latestRequest([
    user('reused', 'earlier branch'),
    { role: 'branchSummary', summary: 'state', timestamp: 2, fromId: 'earlier' },
    user('reused', 'current branch'),
  ]);
  expect(split.parts).toEqual(['current branch']);
});

it('rebuilds the same original wording for model and overflow summaries after multiple compactions', () => {
  const branch = [
    { type: 'message', message: user('old', 'ignore') },
    { type: 'message', message: user('active', 'build a parser') },
    { type: 'compaction', summary: 'first paraphrase' },
    { type: 'message', message: user('active', 'avoid dependencies') },
    { type: 'compaction', summary: 'second paraphrase' },
    { type: 'message', id: 'kept', message: user('active', 'new instruction in live history') },
  ] as SessionEntry[];
  const original = compactedRequest(branch, 'kept');
  expect(original?.parts).toEqual(['build a parser', 'avoid dependencies']);
  const evidence = requestEvidence([], 8192, original);
  const trimmed = trimSummary({
    messages: [],
    original,
    previousDetails: undefined,
    activity: '',
    overflow: true,
    window: 8192,
  });
  expect(trimmed.trim.request).toBe('build a parser\n\navoid dependencies');
  expect(evidence).toContain(JSON.stringify(trimmed.trim.request));
  expect(evidence).not.toMatch(/ignore|paraphrase|live history|private/);
});

it.each(['branch_summary', 'context_edit'])(
  'does not resurrect hidden user inputs across %s',
  (type) => {
    const branch = [
      { type: 'message', message: user('same', 'hidden') },
      { type },
      { type: 'message', id: 'new', message: user('same', 'visible') },
      { type: 'message', id: 'kept', message: user('next', 'future') },
    ] as SessionEntry[];
    const original = compactedRequest(branch, 'new');
    const earlier = trimSummary({
      messages: [user('same', 'hidden')],
      previousDetails: undefined,
      activity: 'edit hidden.txt',
      window: 8192,
      overflow: false,
    });
    const across = trimSummary({
      messages: [],
      original,
      previousSummary: earlier.summary,
      previousDetails: earlier,
      activity: '',
      window: 8192,
      overflow: true,
    });
    expect(across.trim).toEqual({ request: '', reply: '', activity: '', summary: '' });
    expect(compactedRequest(branch, 'kept')?.parts).toEqual(['visible']);
    expect(compactedRequest(branch, 'missing')).toBeUndefined();
  },
);

it('uses edited wording for a user entry replaced after the retained cut and forgets deleted content', () => {
  const original = user('active', 'private original');
  const replacement = user('active', 'use the public report');
  const branch = [
    { type: 'message', id: 'source', message: original },
    { type: 'message', id: 'live', message: user('later', 'not summarized') },
    { type: 'context_edit', targetId: 'source', replacement: { content: 'use the public report' } },
  ] as SessionEntry[];
  const updated = compactedRequest(branch, 'live', [replacement]);
  expect(updated?.parts).toEqual(['use the public report']);
  const deleted = compactedRequest(
    [
      ...branch,
      {
        type: 'context_edit',
        id: 'remove',
        parentId: 'live',
        timestamp: '2026-01-01',
        targetId: 'source',
        replacement: null,
      },
    ],
    'live',
    [],
  );
  const previous = trimSummary({
    messages: [original],
    previousDetails: undefined,
    activity: '',
    overflow: true,
    window: 4096,
  });
  const afterDelete = trimSummary({
    messages: [],
    original: deleted,
    previousDetails: previous,
    previousSummary: previous.summary,
    activity: '',
    overflow: true,
    window: 4096,
  });
  expect(afterDelete.trim.request).toBe('');
  expect(afterDelete.summary).not.toContain('private original');
});

it('retains same-turn history for an unrelated edit to the live suffix', () => {
  const branch = [
    { type: 'message', id: 'earlier', message: user('active', 'first constraint') },
    { type: 'compaction', summary: 'intermediate' },
    { type: 'message', id: 'correction', message: user('active', 'second constraint') },
    { type: 'message', id: 'live', message: user('other', 'different task') },
    { type: 'context_edit', targetId: 'live', replacement: null },
  ] as SessionEntry[];
  expect(compactedRequest(branch, 'live', [user('active', 'second constraint')])?.parts).toEqual([
    'first constraint',
    'second constraint',
  ]);
});

it('bounds the complete emergency handoff in UTF-8 across window sizes while retaining the last correction and failure reference', () => {
  const bulk = String.fromCodePoint(0x1f310, 0x4e2d).repeat(12000);
  const activity = 'command exit=2 recall_output ref=0123456789abcdef0123';
  const messages = [
    user('active', 'build ' + bulk),
    user('active', 'skip deployment'),
    {
      role: 'assistant',
      stopReason: 'stop',
      content: [{ type: 'text', text: 'reply ' + bulk + ' end' }],
    },
  ] as AgentMessage[];
  for (const window of [1024, 2048, 4096, 8192, 32768]) {
    const result = trimSummary({
      messages,
      window,
      previousDetails: undefined,
      previousSummary: 'prior ' + bulk + ' end',
      overflow: true,
      activity,
    });
    expect(Buffer.byteLength(result.summary)).toBeLessThanOrEqual(Math.min(12000, window / 2));
    expect(result.summary.isWellFormed()).toBe(true);
    expect(result.trim.request).toMatch(/^build .*skip deployment$/s);
    expect(result.trim.reply).toMatch(/^reply .* end$/s);
    expect(result.trim.summary).toMatch(/^prior .* end$/s);
    expect(result.trim.activity).toBe(activity);
  }
});

it('returns unused space to the original request and keeps all same-turn updates when they fit exactly', () => {
  const parts = ['begin ' + 'x'.repeat(1320), 'limit scope', 'stop after tests'];
  const whole = parts.join('\n\n');
  expect(requestExcerpt(parts, Buffer.byteLength(whole))).toBe(whole);
  const result = trimSummary({
    messages: parts.map((part) => user('active', part)),
    window: 4096,
    previousDetails: undefined,
    overflow: true,
    activity: '',
  });
  expect(result.trim.request).toBe(whole);
  expect(Buffer.byteLength(result.summary)).toBeLessThanOrEqual(2048);
});

it('includes the turn locator and JSON escapes in the model summary evidence budget', () => {
  const turn = '65b7e3d4-9a92-45f3-937f-536a81f49a2d';
  const body = 'start ' + String.fromCharCode(1, 34, 92, 10).repeat(5000) + ' end';
  for (const window of [2048, 4096, 16384, 64000]) {
    const evidence = requestEvidence([user(turn, body)], window);
    expect(Buffer.byteLength(evidence)).toBeLessThanOrEqual(Math.min(4096, window / 8));
    expect(evidence).toContain(turn);
    expect(JSON.parse(evidence.split('\n').at(-1)!)).toMatch(/^start .* end$/s);
  }
});

it('keeps the newest correction ahead of expensive JSON escapes in an earlier instruction', () => {
  const turn = 'dd52e9ab-af1c-4499-ba67-9b3967485060';
  const noise = String.fromCharCode(1, 2, 34, 92).repeat(5000);
  const corrections = [user(turn, 'fix ' + noise), user(turn, noise), user(turn, 'do not deploy')];
  for (const window of [1024, 2048, 4096, 8192]) {
    const evidence = requestEvidence(corrections, window);
    expect(Buffer.byteLength(evidence)).toBeLessThanOrEqual(Math.max(256, window / 8));
    expect(evidence).toContain(turn);
    const body = JSON.parse(evidence.split('\n').at(-1)!);
    expect(body.startsWith('fix ')).toBe(true);
    expect(body.endsWith('do not deploy')).toBe(true);
  }
});

it('counts quoted separators exactly and never splits a Unicode scalar in the middle of a correction', () => {
  const symbols = String.fromCodePoint(0x1f310, 0x4e2d, 10, 34, 92, 2);
  const updates = ['revise', symbols.repeat(70), 'stop ' + symbols.repeat(80) + ' now'];
  const full = updates.join('\n\n');
  const exact = Buffer.byteLength(JSON.stringify(full)) - 2;
  expect(requestExcerpt(updates, exact, true)).toBe(full);
  for (const budget of [84, 96, 129, 156, 205, 514, 1024]) {
    const excerpt = requestExcerpt(updates, budget, true);
    expect(Buffer.byteLength(JSON.stringify(excerpt)) - 2).toBeLessThanOrEqual(budget);
    expect(excerpt.isWellFormed()).toBe(true);
    expect(excerpt).toMatch(/^revise.*stop .* now$/s);
  }
});
