import { loadLlmConfig } from './llm-config';
import { protectSecret } from '../../data/diagnostics/redact';

export function resolveProviderKey(key: string) {
  if (!key || !key.startsWith('env:')) return key;
  const name = key.slice(4);
  if (!/^NISYRO_KEY_[A-Za-z0-9_]{1,100}$/.test(name)) return '';
  const value = process.env[name]?.trim();
  if (!value || value.length > 4096 || /[\r\n]/.test(value)) return '';
  protectSecret(value);
  return value;
}

export function runtimeProviders() {
  return loadLlmConfig().providers.map((provider) => ({
    ...provider,
    apiKey: resolveProviderKey(provider.apiKey),
  }));
}
