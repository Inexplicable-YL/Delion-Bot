import type { AssistantMessage } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { messageUsage, normalizeUsage } from '../../../../src/core/agent/context/usage-normalize';
import { UsageCalibration } from '../../../../src/core/agent/context/usage-calibration';

const model = {
  id: 'model-a',
  provider: 'provider-a',
  api: 'anthropic-messages',
  baseUrl: 'https://example.invalid',
};

function reply(input: number, cacheRead = 0, timestamp = 1): AssistantMessage {
  return {
    role: 'assistant',
    api: 'anthropic-messages',
    provider: 'provider-a',
    model: 'model-a',
    timestamp,
    stopReason: 'stop',
    content: [{ type: 'text', text: 'ok' }],
    usage: {
      input,
      output: 10,
      cacheRead,
      cacheWrite: 0,
      totalTokens: input + cacheRead + 10,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as AssistantMessage;
}

it('normalizes provider aliases and flags anomalous usage fields', () => {
  expect(
    normalizeUsage({
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 50,
      cache_creation_input_tokens: 10,
      total_tokens: 180,
      reasoning_tokens: 5,
    }),
  ).toMatchObject({
    input: 100,
    output: 20,
    cacheRead: 50,
    cacheWrite: 10,
    promptTokens: 160,
    contextTokens: 180,
    valid: true,
    anomalies: [],
  });
  expect(
    normalizeUsage({
      input: 100,
      output: 20,
      cacheRead: 50,
      cacheWrite: 10,
      cacheWrite1h: 20,
      reasoning: 25,
      totalTokens: 500,
      cost: { input: 1, output: -1 },
    }),
  ).toMatchObject({ valid: false });
  expect(
    normalizeUsage({
      input: 100,
      output: 20,
      cacheRead: 50,
      cacheWrite: 10,
      cacheWrite1h: 20,
      reasoning: 25,
      totalTokens: 500,
      cost: { input: 1, output: -1 },
    })?.anomalies,
  ).toEqual(
    expect.arrayContaining([
      'total-mismatch',
      'reasoning-mismatch',
      'cache-split-mismatch',
      'cost-mismatch',
    ]),
  );
  expect(normalizeUsage({ input: -1 })).toMatchObject({ valid: false });
  expect(normalizeUsage({})).toBeUndefined();
  expect(normalizeUsage(null)).toBeUndefined();
});

it('calibrates local estimates from matching reported prompt usage', () => {
  const calibration = new UsageCalibration();
  const samples: [number, number][] = [
    [1000, 1060],
    [2000, 2120],
    [3000, 3180],
  ];
  for (const [local, reportedInput] of samples) {
    calibration.begin(model, local);
    calibration.record(reply(reportedInput));
  }
  const prediction = calibration.predict(model, 2500);
  expect(prediction).toMatchObject({
    localTokens: 2500,
    tokens: 2650,
    adjustment: 150,
    samples: 3,
    applied: true,
  });
  expect(prediction.ratio).toBeCloseTo(1.06, 2);
  expect(prediction.confidence).toBeGreaterThan(0.25);
  expect(
    calibration.adjustMeasured(model, { tokens: 2500, reported: 0, trailing: 2500 }),
  ).toMatchObject({ tokens: 2650, reported: 0, trailing: 2500 });
  const anchored = calibration.adjustMeasured(model, {
    tokens: 3100,
    reported: 3000,
    trailing: 100,
  });
  expect(anchored).toMatchObject({ reported: 3000, trailing: 106, tokens: 3106 });
  expect(calibration.records()).toEqual([
    expect.objectContaining({
      provider: 'provider-a',
      api: 'anthropic-messages',
      model: 'model-a',
      samples: 3,
      localTokens: 2000,
      actualTokens: 2120,
      biasTokens: 120,
      biasPercent: 6,
      slope: 1.06,
      intercept: 0,
    }),
  ]);
});

it('ignores mismatched replies, failures and small samples', () => {
  const calibration = new UsageCalibration();
  calibration.begin(model, 1000);
  calibration.record({ ...reply(1100), provider: 'provider-b' });
  expect(calibration.records()).toEqual([]);
  calibration.begin(model, 1000);
  calibration.record({ ...reply(1100), stopReason: 'error' });
  expect(calibration.records()).toEqual([]);
  calibration.begin(model, 1000);
  calibration.record(reply(1100));
  expect(calibration.predict(model, 1000)).toMatchObject({
    tokens: 1000,
    samples: 1,
    applied: false,
  });
  expect(calibration.adjustMeasured(model, { tokens: 1000, reported: 0, trailing: 1000 })).toEqual({
    tokens: 1000,
    reported: 0,
    trailing: 1000,
  });
  calibration.begin(model, 1000);
  calibration.cancel();
  calibration.record(reply(5000));
  expect(calibration.records()[0]?.samples).toBe(1);
});

it('discards samples taken before tool definitions were measured', () => {
  const calibration = new UsageCalibration();
  for (const local of [1000, 2000, 3000]) {
    calibration.begin(model, local);
    calibration.record(reply(local + 500));
  }
  for (const local of [2500, 3500]) {
    calibration.begin(model, local, true);
    calibration.record(reply(local));
  }
  expect(calibration.records()[0]).toMatchObject({ samples: 2, biasTokens: 0 });
  const measured = { tokens: 3000, reported: 0, trailing: 3000 };
  expect(calibration.adjustMeasured(model, measured)).toEqual(measured);
});

it('exposes usage normalization for an assistant message', () => {
  expect(messageUsage(reply(100, 50))).toMatchObject({
    promptTokens: 150,
    contextTokens: 160,
    valid: true,
  });
});
