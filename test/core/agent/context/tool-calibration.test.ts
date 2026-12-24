import { it, expect, vi, afterEach } from 'vitest';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { ToolCalibration } from '../../../../src/core/agent/context/tool-calibration';
import {
  requestEstimate,
  requestProjection,
  requestTokens,
} from '../../../../src/core/agent/context/context-usage';

const tools = [
  { name: 'search', description: 'Find text', parameters: { type: 'object', properties: {} } },
] as never;
const model = {
  id: 'm',
  baseUrl: 'https://example.com',
  provider: 'local',
  api: 'anthropic-messages',
  contextWindow: 8192,
  maxTokens: 512,
};
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(['anthropic-messages', 'google-generative-ai'])(
  'only replaces tool cost for the calibrated %s route and schema',
  async (api) => {
    const route = { ...model, api };
    const calibration = new ToolCalibration();
    const auth = async () => 'test';
    const count = vi.fn(async (_url: string, options: RequestInit) => {
      const tokens = String(options.body).includes('search') ? 240 : 10;
      return Response.json(
        api === 'anthropic-messages' ? { input_tokens: tokens } : { totalTokens: tokens },
      );
    });
    vi.stubGlobal('fetch', count);
    await Promise.all([
      calibration.refresh(route, tools, auth),
      calibration.refresh(route, tools, auth),
    ]);
    await calibration.refresh(route, tools, auth);
    expect(count).toHaveBeenCalledTimes(2);
    expect(
      calibration.read({ ...route, baseUrl: 'https://other.example.com' }, tools),
    ).toBeUndefined();
    expect(calibration.read(route, [])).toBeUndefined();
    expect(calibration.records()).toEqual([
      { provider: 'local', api, model: 'm', tools: 1, state: 'ready', tokens: 230 },
    ]);
    const system = { role: 'system' as const, content: 'private', timestamp: 1, toolsAdded: tools };
    const projection = requestProjection([system], route, () => 10, getCurrentSystemMessage, {
      calibration,
    });
    expect(
      projection.estimate(system) - projection.estimate({ ...system, toolsAdded: undefined }),
    ).toBe(230);
    const sent = [system, { role: 'user' as const, content: 'go', timestamp: 2 }];
    const estimate = requestEstimate(route, () => 10, { calibration });
    expect(requestTokens(sent, estimate, getCurrentSystemMessage([system]))).toBe(
      projection.measure({ messages: sent, tokens: 0, rewrittenAt: undefined }, []).tokens,
    );
    expect(JSON.stringify(count.mock.calls)).not.toContain('private');
  },
);

it.each([
  {
    api: 'openai-responses',
    baseUrl: 'https://api.example.com/v1',
    url: 'https://api.example.com/v1/responses/input_tokens',
    payload: (tokens: number) => ({ input_tokens: tokens }),
  },
  {
    api: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    url: 'https://open.bigmodel.cn/api/paas/v4/tokenizer',
    payload: (tokens: number) => ({ usage: { total_tokens: tokens } }),
  },
  {
    api: 'openai-completions',
    baseUrl: 'https://api.moonshot.ai/v1',
    url: 'https://api.moonshot.ai/v1/tokenizers/estimate-token-count',
    payload: (tokens: number) => ({ data: { total_tokens: tokens } }),
  },
])(
  'calibrates OpenAI compatible tool cost through $url',
  async ({ api, baseUrl, url, payload }) => {
    const calibration = new ToolCalibration();
    const count = vi.fn(async (requested: string, options: RequestInit) => {
      expect(requested).toBe(url);
      return Response.json(payload(String(options.body).includes('search') ? 240 : 10));
    });
    vi.stubGlobal('fetch', count);
    const route = { ...model, api, baseUrl };
    await calibration.refresh(route, tools, async () => 'test');
    expect(count).toHaveBeenCalledTimes(2);
    expect(calibration.read(route, tools)).toBe(230);
  },
);

it('leaves OpenAI compatible providers without a counting endpoint on the local estimate', async () => {
  const calibration = new ToolCalibration();
  const count = vi.fn();
  vi.stubGlobal('fetch', count);
  const route = { ...model, api: 'openai-completions', baseUrl: 'https://api.deepseek.com' };
  await calibration.refresh(route, tools, async () => 'test');
  expect(count).not.toHaveBeenCalled();
  expect(calibration.read(route, tools)).toBeUndefined();
  expect(calibration.records()).toEqual([]);
});

it('reports pending, unchecked, and cooled-down tool calibrations', async () => {
  const calibration = new ToolCalibration();
  let release!: (value: string | undefined) => void;
  const pending = calibration.refresh(
    model,
    tools,
    () =>
      new Promise<string | undefined>((resolve) => {
        release = resolve;
      }),
  );
  expect(calibration.records()).toEqual([
    { provider: 'local', api: 'anthropic-messages', model: 'm', tools: 1, state: 'pending' },
  ]);
  release(undefined);
  await pending;
  expect(calibration.records()).toEqual([
    { provider: 'local', api: 'anthropic-messages', model: 'm', tools: 1, state: 'unchecked' },
  ]);
  const failed = new ToolCalibration();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 404 })),
  );
  await failed.refresh(model, tools, async () => 'test');
  expect(failed.records()).toEqual([
    {
      provider: 'local',
      api: 'anthropic-messages',
      model: 'm',
      tools: 1,
      state: 'unavailable',
      retryAt: expect.any(Number),
    },
  ]);
});

it('falls back locally and cools down unavailable counting endpoints', async () => {
  const calibration = new ToolCalibration();
  const count = vi.fn(async () => new Response('', { status: 404 }));
  vi.stubGlobal('fetch', count);
  for (let i = 0; i < 2; i++) await calibration.refresh(model, tools, async () => 'test');
  expect(calibration.read(model, tools)).toBeUndefined();
  expect(count).toHaveBeenCalledTimes(1);
  expect(calibration.records()).toEqual([
    expect.objectContaining({ state: 'unavailable', retryAt: expect.any(Number) }),
  ]);
});
