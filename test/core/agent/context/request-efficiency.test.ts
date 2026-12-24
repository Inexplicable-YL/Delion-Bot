import { expect, it } from 'vitest';
import type {
  DetailedProfileDiff,
  RequestProfile,
} from '../../../../src/core/agent/context/request-profile';
import type {
  RequestTraceEntry,
  RequestTraceUsage,
} from '../../../../src/core/agent/context/request-trace';
import { requestEfficiency } from '../../../../src/core/agent/context/request-efficiency';
import { RequestTrace } from '../../../../src/core/agent/context/request-trace';
import { requestReport } from '../../../../src/core/agent/context/inspection/request-structure';

const profile: RequestProfile = {
  route: 'route',
  provider: 'anthropic',
  api: 'anthropic-messages',
  model: 'model-a',
  tools: [],
  toolsDigest: 'tools',
  toolsCacheMarkers: 0,
  system: { blocks: [], digest: 'system', bytes: 0, cacheMarkers: 0 },
  messages: [],
  cachePolicy: 'policy',
  cachePositions: 'positions',
  cacheMarkers: 0,
  bodyBytes: 100,
};

function usage(prompt: number, cacheRead: number, cost = 0): RequestTraceUsage {
  return {
    input: prompt - cacheRead,
    output: 10,
    cacheRead,
    cacheWrite: 0,
    promptTokens: prompt,
    contextTokens: prompt + 10,
    anomalies: [],
    invalid: false,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: cost,
      valid: true,
    },
  };
}

function entry(
  index: number,
  input: {
    accepted?: boolean;
    model?: string;
    relation?: DetailedProfileDiff['relation'];
    diff?: Partial<DetailedProfileDiff>;
    usage?: RequestTraceUsage;
    elapsedMs?: number;
  } = {},
): RequestTraceEntry {
  const diff: DetailedProfileDiff = {
    relation: input.relation ?? 'append',
    sharedMessages: 0,
    sharedBytes: 0,
    previousMessages: 1,
    currentMessages: 2,
    bodyBytesAfter: 100,
    ...input.diff,
  };
  return {
    index,
    timestamp: index,
    ...(input.elapsedMs !== undefined && { elapsedMs: input.elapsedMs }),
    accepted: input.accepted ?? true,
    model: {
      provider: 'anthropic',
      api: 'anthropic-messages',
      model: input.model ?? 'model-a',
    },
    profile,
    diff,
    ...(input.usage && { usage: input.usage }),
  };
}

it('summarizes cache reads, rejected work, duplicate payloads, and prefix changes', () => {
  const entries = [
    entry(1, { relation: 'initial', usage: usage(100, 0, 0.5) }),
    entry(2, {
      accepted: false,
      elapsedMs: 80,
      usage: usage(120, 0, 0.2),
    }),
    entry(3, { relation: 'identical', usage: usage(120, 0, 0.2) }),
    entry(4, {
      model: 'model-b',
      relation: 'route_change',
      usage: usage(140, 70, 0.3),
    }),
    entry(5, {
      model: 'model-b',
      relation: 'diverged',
      diff: {
        area: 'system',
        system: {
          changed: true,
          blockChanges: [0],
          before: 1,
          after: 1,
          bytesBefore: 10,
          bytesAfter: 12,
        },
      },
      usage: usage(150, 140, 0.1),
    }),
    entry(6, {
      model: 'model-b',
      relation: 'diverged',
      diff: {
        area: 'tools',
        tools: { added: ['search'], removed: [], changed: [], before: 1, after: 2 },
      },
      usage: usage(160, 150, 0.1),
    }),
  ];
  const result = requestEfficiency(entries);
  expect(result.summary).toEqual({
    rejected: 1,
    rejectedPromptTokens: 120,
    identicalRequests: 1,
    identicalPromptTokens: 120,
    prefixChanges: {
      route: 1,
      system: 1,
      tools: 1,
    },
    routeSwitches: 1,
    toolChanges: 1,
    systemChanges: 1,
    cacheReadPercent: 46,
    costTotal: 1.4,
    averageRequestMs: 80,
    averageRejectedLatencyMs: 80,
  });
  expect(result.advice.join(' ')).toContain('identical request payload was sent');
  expect(result.advice.join(' ')).toContain('1 rejected request consumed 120 prompt tokens');
  expect(result.advice.join(' ')).toContain('model route changed 1 time');
  expect(result.advice.join(' ')).toContain('Tool definitions changed 1 time');
  expect(result.advice.join(' ')).toContain('system prompt changed 1 time');
});

it('distinguishes cache policy and marker changes without usage samples', () => {
  const result = requestEfficiency([
    entry(1, { relation: 'initial' }),
    entry(2, { diff: { cache: 'policy_change' } }),
    entry(3, { diff: { cache: 'relocated' } }),
    entry(4, { diff: { cache: 'policy_change' }, accepted: false }),
  ]);
  expect(result.summary.prefixChanges).toEqual({
    'cache-policy': 2,
    'cache-markers': 1,
  });
  expect(result.summary.cacheReadPercent).toBeUndefined();
  expect(result.summary.costTotal).toBeUndefined();
  expect(result.advice).toEqual(['1 rejected request was sent.']);
});

it('reports no cache reads when repeated requests never hit the cache', () => {
  const result = requestEfficiency([
    entry(1, { relation: 'initial', usage: usage(100, 0) }),
    entry(2, { usage: usage(100, 0) }),
  ]);
  expect(result.summary.cacheReadPercent).toBe(0);
  expect(result.advice.at(-1)).toContain('no cache reads');
});

it('reports weighted prefix reuse and request latency', () => {
  const result = requestEfficiency([
    entry(1, { relation: 'initial' }),
    entry(2, {
      elapsedMs: 20,
      diff: { bodyBytesBefore: 100, sharedPrefixBytes: 80, sharedPrefixPercent: 80 },
    }),
    entry(3, {
      elapsedMs: 40,
      diff: { bodyBytesBefore: 120, sharedPrefixBytes: 30, sharedPrefixPercent: 25 },
    }),
  ]);
  expect(result.summary).toMatchObject({
    prefixReusePercent: 50,
    prefixTransitions: 2,
    averageRequestMs: 30,
  });
  expect(result.advice.join(' ')).toContain('Prefix reuse averaged 50% across 2 transitions');
});

it('includes efficiency in the request report summary and omits it when empty', () => {
  const trace = new RequestTrace();
  trace.record({
    accepted: true,
    model: { id: 'model-a', provider: 'anthropic', api: 'anthropic-messages' },
    profile,
    diff: {
      relation: 'initial',
      sharedMessages: 0,
      sharedBytes: 0,
      previousMessages: 0,
      currentMessages: 0,
      bodyBytesAfter: 100,
    },
    usage: usage(50, 25),
  });
  const report = requestReport(trace);
  expect(report.summary.efficiency).toMatchObject({
    rejected: 0,
    routeSwitches: 0,
    toolChanges: 0,
    cacheReadPercent: 50,
  });
  const empty = requestReport(new RequestTrace());
  expect((empty.summary as { efficiency?: unknown }).efficiency).toBeUndefined();
});
