import { expect, it } from 'vitest';
import {
  estimateRequestUsage,
  messageTokens,
} from '../../../../src/core/agent/session/context-usage';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const model = { id: 'one', provider: 'local' };
const estimate = () => 10;
const user = { role: 'user' as const, content: 'a'.repeat(40), timestamp: 1 };
const answer = {
  role: 'assistant',
  api: 'openai-completions',
  timestamp: 2,
  provider: 'local',
  model: 'one',
  content: [],
  stopReason: 'stop',
  usage: {
    input: 200,
    output: 12,
    cacheRead: 150,
    cacheWrite: 0,
    totalTokens: 362,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
} as AgentMessage;

it('anchors the tail at a matching provider measurement and includes cached input once', () => {
  const tail = { ...user, content: String.fromCodePoint(0x4e2d).repeat(40) };
  const usage = estimateRequestUsage([user, answer, tail], model, estimate, []);
  expect(usage).toEqual({ tokens: 392, reported: 362, trailing: 30 });
  expect(estimateRequestUsage([user, answer, tail], { ...model, id: 'two' }, estimate, [])).toEqual(
    {
      tokens: 50,
      reported: 0,
      trailing: 50,
    },
  );
  const summary = { role: 'compactionSummary', summary: 'history' } as AgentMessage;
  expect(estimateRequestUsage([answer, summary, tail], model, estimate, []).reported).toBe(0);
});

it('accounts for multibyte tool content without charging for encoded image bytes', () => {
  const message = {
    role: 'toolResult',
    content: [
      { type: 'text', text: String.fromCodePoint(0x4e2d).repeat(40) },
      { type: 'image', mimeType: 'image/png', data: 'a'.repeat(100000) },
    ],
  } as AgentMessage;
  expect(messageTokens(message, () => 1210)).toBe(1230);
  expect(messageTokens(user, estimate)).toBe(10);
});

it('excludes retained replies until a measurement is recorded on the new branch segment', () => {
  const summary = { role: 'compactionSummary', summary: 'history' } as AgentMessage;
  const previous = { type: 'message', message: answer };
  const boundary = { type: 'compaction' };
  const branch = [previous, boundary];
  const projected = [summary, answer, user];
  expect(estimateRequestUsage(projected, model, estimate, branch as never)).toEqual({
    tokens: 30,
    reported: 0,
    trailing: 30,
  });
  const latest = { ...answer, timestamp: 3 };
  const updated = [...branch, { type: 'message', message: latest }];
  expect(
    estimateRequestUsage([...projected, latest], model, estimate, updated as never).reported,
  ).toBe(362);
  expect(
    estimateRequestUsage([...projected, latest], model, estimate, [
      ...updated,
      { type: 'context_edit' },
    ] as never).reported,
  ).toBe(0);
});
