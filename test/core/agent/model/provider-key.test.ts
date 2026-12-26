import { afterEach, expect, it, vi } from 'vitest';
import { loadLlmConfig, saveLlmConfig } from '../../../../src/core/agent/model/llm-config';
import {
  runtimeProviders,
  resolveProviderKey,
} from '../../../../src/core/agent/model/provider-key';

afterEach(() => vi.unstubAllEnvs());

it('stores only a reference and resolves the current value at the call boundary', async () => {
  const key = 'env:NISYRO_KEY_WORK';
  await saveLlmConfig({
    providers: [
      {
        id: '1',
        name: 'work',
        apiKey: key,
        piProvider: null,
        baseUrl: 'https://example.com',
        models: ['test'],
        enabled: true,
      },
    ],
  });
  vi.stubEnv('NISYRO_KEY_WORK', 'first-value');
  expect(runtimeProviders()[0]?.apiKey).toBe('first-value');
  vi.stubEnv('NISYRO_KEY_WORK', 'rotated-value');
  expect(runtimeProviders()[0]?.apiKey).toBe('rotated-value');
  expect(loadLlmConfig().providers[0]?.apiKey).toBe(key);
  vi.stubEnv('NISYRO_KEY_WORK', undefined);
  expect(runtimeProviders()[0]?.apiKey).toBe('');
  expect(resolveProviderKey('env:PATH')).toBe('');
  expect(resolveProviderKey('literal')).toBe('literal');
});
