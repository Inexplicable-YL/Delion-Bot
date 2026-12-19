import { budgetResults } from '../../../../src/core/agent/context/result-budget';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import {
  estimateRequestUsage,
  messageTokens,
} from '../../../../src/core/agent/context/context-usage';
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

it('anchors the tail at a matching provider measurement and includes cached input once', async () => {
  const tail = { ...user, content: String.fromCodePoint(0x4e2d).repeat(40) };
  const usage = await estimateRequestUsage([user, answer, tail], model, estimate, []);
  expect(usage).toEqual({ tokens: 392, reported: 362, trailing: 30 });
  expect(
    await estimateRequestUsage([user, answer, tail], { ...model, id: 'two' }, estimate, []),
  ).toEqual({
    tokens: 50,
    reported: 0,
    trailing: 50,
  });
  const summary = { role: 'compactionSummary', summary: 'history' } as AgentMessage;
  expect((await estimateRequestUsage([answer, summary, tail], model, estimate, [])).reported).toBe(
    0,
  );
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

it('excludes retained replies until a measurement is recorded on the new branch segment', async () => {
  const summary = { role: 'compactionSummary', summary: 'history' } as AgentMessage;
  const previous = { type: 'message', message: answer };
  const boundary = { type: 'compaction' };
  const branch = [previous, boundary];
  const projected = [summary, answer, user];
  expect(await estimateRequestUsage(projected, model, estimate, branch as never)).toEqual({
    tokens: 30,
    reported: 0,
    trailing: 30,
  });
  const latest = { ...answer, timestamp: 3 };
  const updated = [...branch, { type: 'message', message: latest }];
  expect(
    (await estimateRequestUsage([...projected, latest], model, estimate, updated as never))
      .reported,
  ).toBe(362);
  expect(
    (
      await estimateRequestUsage([...projected, latest], model, estimate, [
        ...updated,
        { type: 'context_edit' },
      ] as never)
    ).reported,
  ).toBe(0);
});

it('prices screenshots by pixel dimensions independent of encoding and never re-prices reported history', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000078000000438', 'hex');
  const jpeg = Buffer.from('ffd8ffe000040001ffc20011080438078003012200021101031101', 'hex');
  const webp = Buffer.from('524946460000000057454250565038580a000000000000007f0700370400', 'hex');
  const image = (bytes: Buffer, format: string): AgentMessage => ({
    ...user,
    content: [{ type: 'image', mimeType: 'image/' + format, data: bytes.toString('base64') }],
  });
  const screenshot = image(png, 'png');
  const cost = messageTokens(screenshot, estimateTokens);
  expect(cost).toBeGreaterThan(1200);
  expect(messageTokens(image(jpeg, 'jpeg'), estimateTokens)).toBe(cost);
  expect(messageTokens(image(webp, 'webp'), estimateTokens)).toBe(cost);
  const icon = image(Buffer.from('47494638396110001000', 'hex'), 'gif');
  expect(messageTokens(icon, estimateTokens)).toBeLessThan(cost);
  expect(
    (await estimateRequestUsage([screenshot, answer, icon], model, estimateTokens, [])).tokens,
  ).toBe(362 + messageTokens(icon, estimateTokens));
});

it('keeps the upstream image estimate when a bounded header cannot supply dimensions', () => {
  for (const data of [
    'ffd8ffe00000ffda0000',
    'ffd8ffc20011080438ff',
    '47494638396100001000',
    '524946460000000057454250565038580a00000000000000',
  ]) {
    const message: AgentMessage = {
      ...user,
      content: [
        {
          type: 'image',
          mimeType: 'image/jpeg',
          data: Buffer.from(data, 'hex').toString('base64'),
        },
      ],
    };
    expect(messageTokens(message, estimateTokens)).toBe(estimateTokens(message));
  }
});

it('counts the active system message once after changing models', async () => {
  const initial = {
    role: 'system' as const,
    content: '',
    sections: { role: 'old system', skills: 'persisted' },
    timestamp: 1,
  };
  const updated = {
    role: 'system' as const,
    content: '',
    sections: { role: 'updated system' },
    timestamp: 3,
  };
  const projected = await estimateRequestUsage(
    [initial, user, answer, updated],
    { ...model, id: 'new' },
    estimate,
    [],
  );
  expect(projected).toEqual({ tokens: 30, trailing: 30, reported: 0 });
  const merged = await estimateRequestUsage([initial, updated], model, estimateTokens, []);
  expect(merged.tokens).toBe(
    estimateTokens({ ...updated, sections: { role: 'updated system', skills: 'persisted' } }),
  );
});

it('rejects retained measurements with the same timestamp as a different reply and accepts the actual new message', async () => {
  const later = {
    ...answer,
    content: [{ type: 'text' as const, text: 'new reply' }],
  } as AgentMessage;
  const branch = [
    { type: 'message', message: answer },
    { type: 'context_edit' },
    { type: 'message', message: later },
  ] as never;
  expect((await estimateRequestUsage([answer, user], model, estimate, branch)).reported).toBe(0);
  expect(
    (await estimateRequestUsage([structuredClone(later), user], model, estimate, branch)).reported,
  ).toBe(362);
});

it('recounts the active system state on a schema update or a protocol switch', async () => {
  const system = {
    role: 'system' as const,
    content: '',
    sections: { role: 'start' },
    timestamp: 1,
  };
  const change = { ...system, sections: { role: 'changed' } };
  expect(await estimateRequestUsage([system, answer, change, user], model, estimate, [])).toEqual({
    tokens: 30,
    reported: 0,
    trailing: 30,
  });
  expect(
    (
      await estimateRequestUsage(
        [answer, user],
        { ...model, api: 'anthropic-messages' },
        estimate,
        [],
      )
    ).reported,
  ).toBe(0);
});

it('invalidates a measurement only when pressure changed the history it measured', async () => {
  const output = (id: string, size: number): AgentMessage => ({
    role: 'toolResult',
    toolCallId: id,
    toolName: 'command',
    timestamp: 1,
    isError: false,
    content: [{ type: 'text', text: 'b'.repeat(size) }],
  });
  const first = output('first', 6000);
  const next = output('next', 6000);
  const after = { ...answer, timestamp: 8 };
  for (const [messages, expected] of [
    [[first, answer, output('small', 32)], 362],
    [[first, answer, next], 0],
    [[first, answer, next, after], 362],
    [[answer, first, next], 362],
  ] as [AgentMessage[], number][]) {
    const request = budgetResults(messages, 4096);
    const usage = await estimateRequestUsage(
      request.messages,
      model,
      estimate,
      [],
      request.rewrittenAt,
    );
    expect(usage.reported).toBe(expected);
  }
});
