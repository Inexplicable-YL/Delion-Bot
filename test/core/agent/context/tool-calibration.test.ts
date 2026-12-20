import { it, expect, vi, afterEach } from 'vitest';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { ToolCalibration } from '../../../../src/core/agent/context/tool-calibration';
import { requestProjection } from '../../../../src/core/agent/context/context-usage';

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
    const system = { role: 'system' as const, content: 'private', timestamp: 1, toolsAdded: tools };
    const projection = requestProjection([system], route, () => 10, getCurrentSystemMessage, {
      calibration,
    });
    expect(
      projection.estimate(system) - projection.estimate({ ...system, toolsAdded: undefined }),
    ).toBe(230);
    expect(JSON.stringify(count.mock.calls)).not.toContain('private');
  },
);

it('falls back locally and cools down unavailable counting endpoints', async () => {
  const calibration = new ToolCalibration();
  const count = vi.fn(async () => new Response('', { status: 404 }));
  vi.stubGlobal('fetch', count);
  for (let i = 0; i < 2; i++) await calibration.refresh(model, tools, async () => 'test');
  expect(calibration.read(model, tools)).toBeUndefined();
  expect(count).toHaveBeenCalledTimes(1);
});
