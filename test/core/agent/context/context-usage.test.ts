import { encodeMeta } from '../../../../src/core/agent/session/message-input';
import { requestProjection } from '../../../../src/core/agent/context/context-usage';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { budgetResults } from '../../../../src/core/agent/context/result-budget';
import {
  permissionSnapshot,
  projectToolCatalog,
  withCollaborationPrompt,
} from '../../../../src/core/agent/context/request-prefix';
import { fitHistoryWindow } from '../../../../src/core/agent/context/history-window';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import {
  estimateRequestUsage,
  messageTokens,
  projectedUsage,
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

it('counts the current program catalog, script visibility and collaboration sections in the session estimate', async () => {
  await preloadPi();
  const pi = requirePiSync();
  const manager = pi.SessionManager.inMemory();
  const catalog = 'tool definition '.repeat(160);
  const permissions = permissionSnapshot([], 'policy', 'plan', 'project', catalog);
  manager.appendMessage({
    role: 'system',
    content: 'context',
    sections: { role: 'role' },
    timestamp: 0,
  });
  manager.appendCustomMessageEntry(
    permissions.type,
    permissions.content,
    false,
    permissions.details,
  );
  manager.appendCustomMessageEntry('nisyro-ptc-scripts', 'tool paths '.repeat(80), false);
  manager.appendMessage(user);
  const messages = manager.buildSessionContext().messages;
  const original = structuredClone(messages);
  const collaboration = 'collaboration '.repeat(120);
  const usage = { tokens: 0, percent: 0, contextWindow: 64000 };
  const session = {
    messages,
    sessionManager: manager,
    model: { ...model, contextWindow: 64000, maxTokens: 4096 },
  } as Parameters<typeof projectedUsage>[0];
  for (const includeScripts of [false, true]) {
    const prefix = {
      catalog,
      catalogId: permissions.details.catalogId,
      includeScripts,
      collaboration,
    };
    const current = projectedUsage(session, usage, { prefix });
    const visible = withCollaborationPrompt(
      projectToolCatalog(messages, catalog, prefix.catalogId, includeScripts),
      collaboration,
    );
    const expected = await estimateRequestUsage(
      visible,
      model,
      estimateTokens,
      manager.getBranch(),
    );
    expect(current?.tokens).toBe(expected.tokens);
    expect(current?.estimated).toBe(true);
    expect(current!.tokens!).toBeGreaterThan(projectedUsage(session, usage)!.tokens!);
  }
  expect(messages).toEqual(original);
});

it('invalidates previous measurements on an active catalog or mode change and accepts the next measured request', async () => {
  const marker = (mode: string, catalog: string, policy: string) => {
    const snapshot = permissionSnapshot([], policy, mode, null, catalog);
    return {
      role: 'custom' as const,
      customType: snapshot.type,
      details: snapshot.details,
      content: policy,
      timestamp: 1,
      display: false,
    };
  };
  const history = [marker('full', 'old', 'first'), answer, user];
  const fresh = marker('full', 'old', 'second');
  expect((await estimateRequestUsage([...history, fresh], model, estimate, [])).reported).toBe(362);
  for (const next of [
    marker('full', 'new', 'third'),
    marker('plan', 'old', 'plan'),
    marker('full', '', 'direct'),
  ]) {
    const changed = [...history, next];
    expect((await estimateRequestUsage(changed, model, estimate, [])).reported).toBe(0);
    expect(
      (await estimateRequestUsage([...changed, { ...answer, timestamp: 4 }], model, estimate, []))
        .reported,
    ).toBe(362);
  }
});

it('keeps a reliable provider measurement after a bounded history has already been sent', async () => {
  await preloadPi();
  const { getCurrentSystemMessage } = requirePiSync();
  const result: AgentMessage = {
    role: 'toolResult',
    toolCallId: 'log',
    toolName: 'command',
    timestamp: 1,
    isError: false,
    content: [{ type: 'text', text: 'x'.repeat(9600) }],
  };
  const extra = { ...user, content: 'y'.repeat(9600) };
  for (const [history, reported] of [
    [[result, answer, extra], 0],
    [[result, answer, extra, { ...answer, timestamp: 5 }], 362],
    [[answer, extra, result], 362],
  ] as [AgentMessage[], number][]) {
    const fitted = fitHistoryWindow(
      history,
      4096,
      (message) => messageTokens(message, estimateTokens),
      getCurrentSystemMessage,
    );
    expect(fitted.tokens).toBeLessThan(4096);
    const usage = await estimateRequestUsage(
      fitted.messages,
      model,
      estimateTokens,
      [],
      fitted.rewrittenAt,
    );
    expect(usage.reported).toBe(reported);
    if (!reported) expect(usage.tokens).toBe(fitted.tokens);
  }
});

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
  expect(
    messageTokens(screenshot, estimateTokens, 'model', { maxWidth: 800, maxHeight: 600 }),
  ).toBeLessThan(cost);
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

it('explains projected headroom and savings without exposing prompt contents', () => {
  const messages: AgentMessage[] = [
    { role: 'system', content: 'private prompt', timestamp: 0 },
    user,
    answer,
    user,
  ];
  const inspect = (context: 'stages' | 'overview' | 'messages' | 'turns') =>
    JSON.parse(
      inspectProjection(
        { context },
        [],
        messages,
        { ...model, contextWindow: 32000, maxTokens: 4096 },
        estimateTokens,
        getCurrentSystemMessage,
        { autoCompactAt: 12000 },
      ).content[0]!.text,
    );
  const report = inspect('overview');
  expect(report).toMatchObject({ reported: 362, estimatedSuffix: 10, used: 372, remaining: 11628 });
  const stages = inspect('stages');
  expect(stages.items.at(-1).tokens).toBe(report.projectedEstimate);
  expect(stages.items[0].tokens - stages.saved).toBe(report.projectedEstimate);
  expect(inspect('turns').total).toBe(2);
  expect(JSON.stringify([report, stages, inspect('messages')])).not.toContain('private prompt');
});

it('fits an oversized completed reply by turn without losing the latest user input or changing storage', () => {
  const turn = (id: string) => ({ ...user, content: encodeMeta({ turnId: id, body: id }) + id });
  const earlier = {
    ...answer,
    content: [{ type: 'text', text: 'long reply '.repeat(5000) }],
  } as AgentMessage;
  const request = turn('current');
  const history = [turn('original'), earlier, request];
  const projection = requestProjection(
    history,
    { ...model, contextWindow: 8192, maxTokens: 4096 },
    estimateTokens,
    getCurrentSystemMessage,
  );
  const fitted = projection.fit(projection.prepared);
  expect(fitted.tokens).toBeLessThan(4096);
  expect(fitted.messages.at(-1)).toMatchObject({ content: 'current' });
  expect(JSON.stringify(fitted.messages[1])).toContain('original');
  expect(projection.measure(fitted, []).reported).toBe(0);
  expect(JSON.stringify(earlier)).toContain('long reply '.repeat(5000));
  const restricted = requestProjection(
    history,
    { ...model, contextWindow: 8192, maxTokens: 4096 },
    estimateTokens,
    getCurrentSystemMessage,
    { canReadSession: false },
  );
  expect(restricted.fit(restricted.prepared).messages[1]).toEqual(earlier);
});

it('compares reported cache reads only within consecutive compatible requests', () => {
  const measured = (model = 'one', cacheRead = 150, input = 200) => ({
    type: 'message',
    message: { ...answer, model, usage: { cacheRead, input, cacheWrite: 0 } },
  });
  const branch = [
    measured(),
    measured('one', 0),
    measured('two'),
    { type: 'compaction' },
    measured('two'),
    measured('two', 0, 0),
    measured('two'),
  ];
  const report = JSON.parse(
    inspectProjection(
      { context: 'cache' },
      branch as never,
      [],
      { ...model, contextWindow: 32000, maxTokens: 4096 },
      estimateTokens,
      getCurrentSystemMessage,
    ).content[0]!.text,
  );
  expect(report).toMatchObject({
    measured: 5,
    unmeasured: 1,
    prompt: 1600,
    read: 600,
    comparisons: 1,
    dropsToZero: 1,
    items: [
      { boundary: 'unmeasured' },
      { boundary: 'compaction' },
      { boundary: 'model' },
      { readDelta: -150 },
      { boundary: 'start' },
    ],
  });
});

it('accounts for repeated tool evidence without returning the original output', () => {
  const results = Array.from({ length: 8 }, (_, i): AgentMessage => ({
    role: 'toolResult',
    toolName: 'command',
    toolCallId: String(i),
    timestamp: i,
    isError: false,
    content: [{ type: 'text', text: 'private data '.repeat(600) }],
  }));
  const text = inspectProjection(
    { context: 'reductions', tool: 'command' },
    [],
    [
      user,
      ...results.flatMap((result, i) => [
        {
          ...answer,
          stopReason: 'toolUse',
          content: [
            {
              type: 'toolCall',
              id: String(i),
              name: 'command',
              arguments: { command: 'echo test' },
            },
          ],
        } as AgentMessage,
        result,
      ]),
      user,
    ],
    { ...model, contextWindow: 8192, maxTokens: 4096 },
    estimateTokens,
    getCurrentSystemMessage,
  ).content[0]!.text;
  const report = JSON.parse(text);
  expect(report.items[0].original.results).toBe(8);
  expect(report.toolSavings).toBeGreaterThan(0);
  expect(report.originalToolEstimate - report.projectedToolEstimate).toBe(report.toolSavings);
  expect(text).not.toContain('private data');
});
