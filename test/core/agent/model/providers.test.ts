import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialDecryptionError } from '../../../../src/core/ports';
import {
  loadLlmConfig,
  saveLlmConfig,
  type StoredLlmConfig,
} from '../../../../src/core/agent/model/llm-config';
import {
  listLlmProviders,
  removeLlmProvider,
  saveLlmProvider,
  setLlmProviderEnabled,
  usableLlmProviders,
  verifyLlm,
  verifyLlmModel,
} from '../../../../src/core/agent/model/providers';
import { MockOpenAiServer, mockFrames } from '../mock-openai-server';
import { resolveModel, summarizeSessionTitle } from '../../../../src/core/agent/pi';

vi.mock('../../../../src/core/agent/pi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/core/agent/pi')>()),
  llmCatalog: vi.fn(async () => [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      models: [
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          contextWindow: 1000000,
          maxOutputTokens: 384000,
          vision: false,
          effortLevels: ['none', 'low', 'high', 'max'],
        },
      ],
    },
  ]),
}));

vi.mock('../../../../src/core/agent/model/llm-config', () => ({
  loadLlmConfig: vi.fn(),
  saveLlmConfig: vi.fn(),
}));

const loadMock = vi.mocked(loadLlmConfig);
const saveMock = vi.mocked(saveLlmConfig);

let config: StoredLlmConfig;

beforeEach(() => {
  config = { providers: [] };
  loadMock.mockImplementation(() => config);
  saveMock.mockImplementation(async (next) => {
    config = next;
  });
});

afterEach(() => vi.unstubAllGlobals());

it('sends a separate title request with the selected reasoning effort', async () => {
  const server = await MockOpenAiServer.start();
  try {
    const provider = {
      id: 'title-test',
      name: 'test',
      baseUrl: server.baseUrl,
      apiKey: 'test-only',
      models: ['title-model'],
      modelConfigs: { 'title-model': { effortLevels: ['low', 'high'] } },
      piProvider: null,
      enabled: true,
    };
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.reasoningDelta('internal reasoning'),
        mockFrames.textDelta('  咖啡冲煮  '),
        mockFrames.finishFrame('stop'),
      ],
    });
    const question = '怎么用手冲壶冲咖啡？';
    await expect(
      summarizeSessionTitle({ provider, model: 'title-model', effort: 'low' }, question),
    ).resolves.toBe('咖啡冲煮');
    expect(server.requests[0]?.body).toMatchObject({
      model: 'title-model',
      reasoning_effort: 'low',
      messages: [{ role: 'system' }, { role: 'user', content: question }],
    });
  } finally {
    await server.close();
  }
}, 15_000);

it.each([
  ['openai-responses', '/v1/responses'],
  ['anthropic-messages', '/v1/messages'],
  ['google-generative-ai', '/v1/models/test-model:streamGenerateContent'],
] as const)('uses %s for both saved models and probes', async (api, path) => {
  const server = await MockOpenAiServer.start();
  try {
    const input = { api, baseUrl: server.baseUrl, apiKey: 'test-only', model: 'test-model' };
    const saved = await saveLlmProvider({ ...input, name: 'test', models: [input.model] });
    expect(saved.api).toBe(api);
    const { model } = await resolveModel({
      provider: config.providers[0]!,
      model: input.model,
      effort: null,
    });
    expect(model.api).toBe(api);
    server.enqueue({ kind: 'status', status: 403, json: { error: { message: 'forbidden' } } });
    await verifyLlmModel(input);
    expect(server.requests[0]?.url.split('?')[0]).toBe(path);
  } finally {
    await server.close();
  }
});

it('replays unsigned reasoning as thinking blocks to a custom Anthropic provider', async () => {
  const server = await MockOpenAiServer.start();
  try {
    const input = {
      api: 'anthropic-messages',
      baseUrl: server.baseUrl,
      apiKey: 'test-only',
      model: 'deepseek-flash',
    };
    await saveLlmProvider({
      ...input,
      name: 'test',
      models: [input.model],
      modelConfigs: { [input.model]: { effortLevels: ['high'] } },
    });
    const { model } = await resolveModel({
      provider: config.providers[0]!,
      model: input.model,
      effort: 'high',
    });
    const message = (type: string, fields: Record<string, unknown>) => ({
      event: type,
      data: { type, ...fields },
    });
    server.enqueue({
      kind: 'sse',
      frames: [
        message('message_start', {
          message: {
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            content: [],
            model: input.model,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        }),
        message('content_block_start', {
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
        message('content_block_delta', {
          index: 0,
          delta: { type: 'text_delta', text: 'OK' },
        }),
        message('content_block_stop', { index: 0 }),
        message('message_delta', {
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 1 },
        }),
        message('message_stop', {}),
      ],
    });
    const { completeSimple } = await import('@earendil-works/pi-ai/compat');
    const reply = await completeSimple(
      model,
      {
        messages: [
          { role: 'user', content: 'check the repository', timestamp: 1 },
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'weigh the options first', thinkingSignature: '' },
              { type: 'text', text: 'Done.' },
            ],
            api: 'anthropic-messages',
            provider: model.provider,
            model: model.id,
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: 2,
          },
          { role: 'user', content: 'continue', timestamp: 3 },
        ],
      },
      { apiKey: 'test-only', maxTokens: 32, reasoning: 'high' },
    );
    expect(reply.stopReason).toBe('stop');
    expect(server.requests[0]?.url.split('?')[0]).toBe('/v1/messages');
    expect(server.requests[0]?.body).toMatchObject({
      messages: [
        { role: 'user' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'weigh the options first', signature: '' },
            { type: 'text', text: 'Done.' },
          ],
        },
        { role: 'user' },
      ],
    });
  } finally {
    await server.close();
  }
});

it('detects actual model output over the same streaming API as chat', async () => {
  const server = await MockOpenAiServer.start();
  try {
    server.enqueue({
      kind: 'sse',
      frames: [mockFrames.textDelta('OK'), mockFrames.finishFrame('stop')],
    });
    expect(
      await verifyLlmModel({ baseUrl: server.baseUrl, apiKey: 'test-only', model: 'test-model' }),
    ).toEqual({ ok: true, message: '模型可用' });
    expect(server.requests[0]?.url).toBe('/v1/chat/completions');
    expect(server.requests[0]?.body).toMatchObject({
      model: 'test-model',
      max_completion_tokens: 256,
    });
    server.enqueue({
      kind: 'status',
      status: 403,
      json: { error: { message: 'private-upstream-message' } },
    });
    const failure = await verifyLlmModel({
      baseUrl: server.baseUrl,
      apiKey: 'test-only',
      model: 'forbidden',
    });
    expect(failure).toEqual({ ok: false, message: '模型检测失败（HTTP 403）' });
  } finally {
    await server.close();
  }
});

it('reuses the stored key for a model probe at any address', async () => {
  const created = await saveLlmProvider(input);
  const fetcher = vi.fn().mockRejectedValue(new TypeError('network'));
  vi.stubGlobal('fetch', fetcher);
  const result = await verifyLlmModel({
    id: created.id,
    baseUrl: 'https://other.example',
    model: 'deepseek-v4-pro',
  });
  expect(result.ok).toBe(false);
  expect(fetcher.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer test-only' });
});

const input = {
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'test-only',
  models: ['deepseek-v4-pro', 'deepseek-flash'],
  piProvider: null,
};

describe('LLM provider config', () => {
  it('takes the address and effort levels of a built-in vendor from the Pi catalog', async () => {
    const view = await saveLlmProvider({
      name: 'DeepSeek',
      apiKey: 'test-only',
      models: ['deepseek-v4-pro'],
      piProvider: 'deepseek',
    });
    expect(view.baseUrl).toBe('https://api.deepseek.com');
    expect(view.modelConfigs?.['deepseek-v4-pro']).toEqual({
      effortLevels: ['none', 'low', 'high', 'max'],
      effort: 'high',
    });
    await expect(
      saveLlmProvider({ ...input, models: ['deepseek-chat'], piProvider: 'deepseek' }),
    ).rejects.toThrow('deepseek-chat');
  });

  it('lets a built-in vendor model override its limits, checked against the catalog values', async () => {
    const builtin = {
      name: 'DeepSeek',
      apiKey: 'test-only',
      models: ['deepseek-v4-pro'],
      piProvider: 'deepseek',
    };
    const view = await saveLlmProvider({
      ...builtin,
      modelConfigs: { 'deepseek-v4-pro': { maxOutputTokens: 500000 } },
    });
    expect(view.modelConfigs?.['deepseek-v4-pro']).toMatchObject({ maxOutputTokens: 500000 });
    await expect(
      saveLlmProvider({
        ...builtin,
        modelConfigs: { 'deepseek-v4-pro': { contextWindow: 200000 } },
      }),
    ).rejects.toThrow('最大输出（384000）必须小于上下文窗口（200000）');
  });

  it('keeps per-model request timeouts in the settings and the resolved model', async () => {
    await saveLlmProvider({
      name: 'custom',
      api: 'openai-completions',
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-only',
      models: ['slow-model'],
      modelConfigs: {
        'slow-model': {
          firstEventTimeoutMs: 600000,
          streamIdleTimeoutMs: 7200000,
          requestTimeoutMs: 9000000,
        },
      },
    });
    const { model } = await resolveModel({
      provider: config.providers[0]!,
      model: 'slow-model',
      effort: null,
    });
    expect(model).toMatchObject({
      firstEventTimeoutMs: 600000,
      streamIdleTimeoutMs: 7200000,
      requestTimeoutMs: 9000000,
    });
    const builtin = await saveLlmProvider({
      name: 'DeepSeek',
      apiKey: 'test-only',
      models: ['deepseek-v4-pro'],
      piProvider: 'deepseek',
      modelConfigs: { 'deepseek-v4-pro': { requestTimeoutMs: 900000 } },
    });
    expect(builtin.modelConfigs?.['deepseek-v4-pro']).toMatchObject({ requestTimeoutMs: 900000 });
  });

  it('rejects invalid model limits and settings for models outside the list', async () => {
    await expect(
      saveLlmProvider({
        ...input,
        modelConfigs: { 'deepseek-v4-pro': { maxOutputTokens: 512000 } },
      }),
    ).rejects.toThrow();
    await expect(
      saveLlmProvider({ ...input, modelConfigs: { 'deepseek-v4-pro': { contextWindow: 8192 } } }),
    ).rejects.toThrow();
    await expect(
      saveLlmProvider({ ...input, modelConfigs: { 'deepseek-v4-pro': { contextWindow: -1 } } }),
    ).rejects.toThrow();
    await expect(
      saveLlmProvider({
        ...input,
        modelConfigs: { 'deepseek-v4-pro': { contextWindow: 1000, maxOutputTokens: 2000 } },
      }),
    ).rejects.toThrow();
    await expect(
      saveLlmProvider({ ...input, modelConfigs: { unknown: { contextWindow: 1000000 } } }),
    ).rejects.toThrow('模型配置必须属于模型列表');
    await expect(
      saveLlmProvider({ ...input, modelConfigs: { 'deepseek-v4-pro': { requestTimeoutMs: 0 } } }),
    ).rejects.toThrow();
  });
  it('can add a provider after the old encrypted config becomes unreadable', async () => {
    loadMock.mockImplementation(() => {
      throw new CredentialDecryptionError('llm-providers', undefined);
    });
    expect((await saveLlmProvider(input)).name).toBe(input.name);
    expect(config.providers).toHaveLength(1);
    expect(config.providers[0]!.apiKey).toBe(input.apiKey);
  });

  it('does not replace an unreadable config when editing an existing provider', async () => {
    loadMock.mockImplementation(() => {
      throw new CredentialDecryptionError('llm-providers', undefined);
    });
    const writes = saveMock.mock.calls.length;
    await expect(
      saveLlmProvider({ ...input, id: '00000000-0000-4000-8000-000000000001' }),
    ).rejects.toThrow(CredentialDecryptionError);
    expect(saveMock.mock.calls).toHaveLength(writes);
  });

  it('saves a new provider with a generated id and returns the masked view', async () => {
    const view = await saveLlmProvider(input);
    expect(view).toEqual({
      id: view.id,
      name: input.name,
      baseUrl: input.baseUrl,
      models: input.models,
      piProvider: null,
      enabled: true,
    });
    expect('apiKey' in view).toBe(false);
    expect(config.providers[0]!.apiKey).toBe('test-only');
  });

  it('keeps the stored key when editing with an empty apiKey', async () => {
    const created = await saveLlmProvider(input);
    await saveLlmProvider({ ...input, id: created.id, apiKey: '', name: 'DeepSeek 备用' });
    expect(config.providers[0]!.apiKey).toBe('test-only');
    expect(config.providers[0]!.name).toBe('DeepSeek 备用');
  });

  it('offers only enabled providers with a key to sessions, keeping disabled ones configured', async () => {
    const created = await saveLlmProvider(input);
    await setLlmProviderEnabled(created.id, false);
    expect(usableLlmProviders()).toEqual([]);
    expect(listLlmProviders()[0]!.enabled).toBe(false);
    await setLlmProviderEnabled(created.id, true);
    expect(usableLlmProviders().map(({ id }) => id)).toEqual([created.id]);
    await expect(
      setLlmProviderEnabled('00000000-0000-4000-8000-000000000000', true),
    ).rejects.toThrow();
    await removeLlmProvider(created.id);
    expect(config.providers).toHaveLength(0);
  });
});

describe('verifyLlm', () => {
  const verifyInput = { baseUrl: 'https://api.deepseek.com', apiKey: 'test-only' };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  it('uses an environment key for discovery without storing or returning its value', async () => {
    const reference = 'env:NISYRO_KEY_DISCOVERY';
    const fetcher = vi.fn().mockResolvedValueOnce(json({ data: [{ id: 'model' }] }));
    vi.stubGlobal('fetch', fetcher);
    vi.stubEnv('NISYRO_KEY_DISCOVERY', 'discovery-secret');
    try {
      const created = await saveLlmProvider({ ...input, apiKey: reference });
      const probe = { id: created.id, baseUrl: input.baseUrl };
      const result = await verifyLlm(probe);
      expect(result.ok).toBe(true);
      expect(fetcher).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ headers: { Authorization: 'Bearer discovery-secret' } }),
      );
      expect(JSON.stringify([created, result, config, listLlmProviders()])).not.toContain(
        'discovery-secret',
      );
      expect(config.providers[0]?.apiKey).toBe(reference);
      vi.stubEnv('NISYRO_KEY_DISCOVERY', undefined);
      expect(usableLlmProviders()).toEqual([]);
      expect((await verifyLlm(probe)).ok).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('uses native authentication and imports Gemini model IDs without the resource prefix', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ models: [{ name: 'models/gemini-test' }] }))
      .mockResolvedValueOnce(json({ data: [{ id: 'claude-test' }] }));
    vi.stubGlobal('fetch', fetcher);
    const baseUrl = 'https://gateway.internal';
    const apiKey = 'test-only';
    const gemini = await verifyLlm({
      api: 'google-generative-ai',
      baseUrl: baseUrl + '/v1beta',
      apiKey,
    });
    expect(gemini.models).toEqual(['gemini-test']);
    expect(fetcher).toHaveBeenCalledWith(
      baseUrl + '/v1beta/models',
      expect.objectContaining({ headers: { 'x-goog-api-key': apiKey } }),
    );
    const anthropic = await verifyLlm({ api: 'anthropic-messages', baseUrl, apiKey });
    expect(anthropic.models).toEqual(['claude-test']);
    expect(fetcher).toHaveBeenCalledWith(
      baseUrl + '/v1/models',
      expect.objectContaining({
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      }),
    );
  });

  it('reuses the stored key of a saved provider when apiKey is omitted, at whatever address is given', async () => {
    const created = await saveLlmProvider(input);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [] }));
    vi.stubGlobal('fetch', fetcher);
    const result = await verifyLlm({ id: created.id, baseUrl: input.baseUrl });
    expect(result).toEqual({
      ok: true,
      message: '连接成功',
      models: [],
      baseUrl: `${input.baseUrl}/v1`,
    });
    expect(fetcher.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer test-only' });
    fetcher.mockClear();
    const elsewhere = await verifyLlm({ id: created.id, baseUrl: 'https://gateway.internal/v1' });
    expect(elsewhere.ok).toBe(true);
    expect(fetcher.mock.calls[0]![0]).toBe('https://gateway.internal/v1/models');
    expect(fetcher.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer test-only' });
  });

  it('allows verification at a new endpoint with an explicit key', async () => {
    const created = await saveLlmProvider(input);
    const fetcher = vi.fn().mockResolvedValue(json({ data: [] }));
    vi.stubGlobal('fetch', fetcher);
    expect(
      (
        await verifyLlm({
          id: created.id,
          baseUrl: 'https://other.example',
          apiKey: 'new-test-key',
        })
      ).ok,
    ).toBe(true);
    expect(fetcher.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer new-test-key' });
  });

  it('reports invalid keys on 401 without trying other candidates', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({ error: {} }, 401));
    vi.stubGlobal('fetch', fetcher);
    const result = await verifyLlm(verifyInput);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('401');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![1]!.headers).toEqual({ Authorization: 'Bearer test-only' });
  });

  it('falls back to {base}/models when /v1/models is missing', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json({ error: {} }, 404))
      .mockResolvedValueOnce(json({ data: [{ id: 'deepseek-chat' }] }));
    vi.stubGlobal('fetch', fetcher);
    const result = await verifyLlm(verifyInput);
    expect(result).toEqual({
      ok: true,
      message: '连接成功，发现 1 个模型',
      models: ['deepseek-chat'],
    });
    expect(fetcher.mock.calls[1]![0]).toBe('https://api.deepseek.com/models');
  });

  it('corrects a bare origin to the versioned root that actually serves the API', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ data: [{ id: 'mimo-v2.6-flash' }] })));
    expect(
      await verifyLlm({ baseUrl: 'http://192.168.60.110:13000/', apiKey: 'test-only' }),
    ).toEqual({
      ok: true,
      message: '连接成功，发现 1 个模型',
      models: ['mimo-v2.6-flash'],
      baseUrl: 'http://192.168.60.110:13000/v1',
    });
  });

  it('does not read a gateway HTML page as an empty model list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<!doctype html><title>New API</title>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );
    const result = await verifyLlm(verifyInput);
    expect(result.ok).toBe(false);
  });
});
