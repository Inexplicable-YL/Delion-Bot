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
