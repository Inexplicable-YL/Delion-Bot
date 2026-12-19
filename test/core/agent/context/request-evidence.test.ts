import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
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
