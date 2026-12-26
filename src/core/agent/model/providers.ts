import { t as i18nT } from '../../protocol/i18n';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  customApiSchema,
  type CustomApi,
  type LlmVerifyInput,
  type LlmModelSettings,
  type LlmProviderView,
  type LlmVerifyResult,
} from '../../protocol/llm';
import {
  LLM_MODEL_LIMIT,
  LLM_DEFAULT_CONTEXT_WINDOW,
  LLM_DEFAULT_OUTPUT_TOKENS,
  llmLimitError,
  llmModelSettings,
  llmModelTimeouts,
  reasoningEffortLevels,
} from '../../protocol/llm-models';
import { llmCatalog, verifyModel } from '../pi';
import { CredentialDecryptionError } from '../../ports';
import {
  loadLlmConfig,
  saveLlmConfig,
  type StoredLlmConfig,
  type StoredLlmProvider,
} from './llm-config';
import { resolveProviderKey, runtimeProviders } from './provider-key';

const idSchema = z.string().uuid();
const nameSchema = z.string().trim().min(1).max(50);
const baseUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .pipe(z.url({ protocol: /^https?$/ }));
const apiKeySchema = z
  .string()
  .trim()
  .max(4096)
  .refine((key) => !key.startsWith('env:') || /^env:NISYRO_KEY_[A-Za-z0-9_]{1,100}$/.test(key), {
    message: i18nT('settings.config_key'),
  });
const modelIdSchema = z.string().trim().min(1).max(200);
const piProviderSchema = z.string().max(64).nullable().optional();
const modelsSchema = z.array(modelIdSchema).min(1).max(LLM_MODEL_LIMIT);
const effortLevelsSchema = z.array(z.enum(reasoningEffortLevels)).max(8).optional();
const timeoutMsSchema = z.number().int().positive().max(2_147_483_647);
const modelSettingsSchema = z
  .object({
    contextWindow: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    vision: z.boolean().optional(),
    effortLevels: effortLevelsSchema,
    effort: z.enum(reasoningEffortLevels).optional(),
    firstEventTimeoutMs: timeoutMsSchema.optional(),
    streamIdleTimeoutMs: timeoutMsSchema.optional(),
    requestTimeoutMs: timeoutMsSchema.optional(),
  })
  .refine(
    (value) => !value.effort || !value.effortLevels || value.effortLevels.includes(value.effort),
    {
      message: i18nT('core.the_default_thinking_intensity'),
    },
  );

const saveInputSchema = z
  .object({
    id: idSchema.optional(),
    name: nameSchema,
    baseUrl: baseUrlSchema.optional(),
    apiKey: apiKeySchema.optional(),
    models: modelsSchema,
    modelConfigs: z.record(modelIdSchema, modelSettingsSchema).optional(),
    api: customApiSchema.optional(),
    piProvider: piProviderSchema,
  })
  .refine(
    (input) => Object.keys(input.modelConfigs ?? {}).every((id) => input.models.includes(id)),
    {
      message: i18nT('core.model_configuration_must_belong'),
    },
  );

function normalizeEffortLevels(levels: string[] | undefined): string[] {
  if (!levels?.length) return [];
  return reasoningEffortLevels.filter((level) => levels.includes(level));
}

function viewOf(provider: StoredLlmProvider): LlmProviderView {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    api: provider.api,
    models: provider.models,
    ...(provider.modelConfigs
      ? {
          modelConfigs: Object.fromEntries(
            provider.models.map((id) => [id, llmModelSettings(provider, id)]),
          ),
        }
      : {}),
    piProvider: provider.piProvider,
    enabled: provider.enabled,
  };
}

export function listLlmProviders(): LlmProviderView[] {
  return loadLlmConfig().providers.map(viewOf);
}

export function llmProviders(): StoredLlmProvider[] {
  return runtimeProviders();
}

export function usableLlmProviders(providers = llmProviders()): StoredLlmProvider[] {
  return providers.filter(({ enabled, apiKey }) => enabled && apiKey);
}

function defaultEffort(levels: string[]): string | undefined {
  const medium = reasoningEffortLevels.indexOf('medium');
  return (
    levels.find((level) => reasoningEffortLevels.indexOf(level as 'medium') >= medium) ??
    levels.at(-1)
  );
}

async function builtinProviderFields(
  piProvider: string,
  models: string[],
  modelConfigs: Record<string, LlmModelSettings> | undefined,
) {
  const vendor = (await llmCatalog()).find(({ id }) => id === piProvider);
  if (!vendor) throw new Error(i18nT('core.this_manufacturer_is_not'));
  const missing = models.filter((id) => !vendor.models.some((model) => model.id === id));
  if (missing.length)
    throw new Error(
      i18nT('core.these_models_are_not', { value0: vendor.name, value1: missing.join('、') }),
    );
  return {
    baseUrl: vendor.baseUrl,
    modelConfigs: Object.fromEntries(
      models.map((id) => {
        const model = vendor.models.find((item) => item.id === id)!;
        const settings = modelConfigs?.[id] ?? {};
        const { contextWindow, maxOutputTokens, effort: preferred } = settings;
        const limits = {
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
        };
        const error = llmLimitError(limits, model);
        if (error) throw new Error(`${id}：${error}`);
        const effort =
          preferred && model.effortLevels.includes(preferred)
            ? preferred
            : defaultEffort(model.effortLevels);
        return [
          id,
          {
            ...limits,
            ...llmModelTimeouts(settings),
            effortLevels: model.effortLevels,
            ...(effort ? { effort } : {}),
          },
        ];
      }),
    ),
  };
}

export async function saveLlmProvider(input: unknown): Promise<LlmProviderView> {
  const parsed = saveInputSchema.parse(input);
  const piProvider = parsed.piProvider ?? null;
  const builtin = piProvider
    ? await builtinProviderFields(piProvider, parsed.models, parsed.modelConfigs)
    : undefined;
  if (!builtin && !parsed.baseUrl) throw new Error(i18nT('core.please_fill_in_the_3'));
  if (!builtin)
    for (const [id, settings] of Object.entries(parsed.modelConfigs ?? {})) {
      const error = llmLimitError(settings, {
        contextWindow: LLM_DEFAULT_CONTEXT_WINDOW,
        maxOutputTokens: LLM_DEFAULT_OUTPUT_TOKENS,
      });
      if (error) throw new Error(`${id}：${error}`);
    }
  const baseUrl = builtin?.baseUrl ?? customBaseUrl(parsed.baseUrl!, parsed.api);
  const modelConfigs = builtin?.modelConfigs ?? parsed.modelConfigs;
  let config: StoredLlmConfig;
  try {
    config = loadLlmConfig();
  } catch (cause) {
    if (parsed.id || !(cause instanceof CredentialDecryptionError)) throw cause;
    config = { providers: [] };
  }
  let provider: StoredLlmProvider | undefined;
  if (parsed.id) {
    provider = config.providers.find(({ id }) => id === parsed.id);
    if (!provider) throw new Error(i18nT('core.the_provider_to_be'));
    Object.assign(provider, {
      name: parsed.name,
      baseUrl,
      models: parsed.models,
      piProvider,
    });
    if (parsed.apiKey) provider.apiKey = parsed.apiKey;
  } else {
    if (!parsed.apiKey) throw new Error(i18nT('core.please_fill_in_api'));
    provider = {
      id: randomUUID(),
      name: parsed.name,
      baseUrl,
      apiKey: parsed.apiKey,
      models: parsed.models,
      piProvider,
      enabled: true,
    };
    config.providers.push(provider);
  }
  if (piProvider) delete provider.api;
  else if (parsed.api) provider.api = parsed.api;
  if (modelConfigs) {
    provider.modelConfigs = Object.fromEntries(
      Object.entries(modelConfigs).map(([id, settings]) => [
        id,
        {
          ...settings,
          ...(settings.effortLevels
            ? { effortLevels: normalizeEffortLevels(settings.effortLevels) }
            : {}),
        },
      ]),
    );
  } else if (provider.modelConfigs) {
    provider.modelConfigs = Object.fromEntries(
      Object.entries(provider.modelConfigs).filter(([id]) => parsed.models.includes(id)),
    );
  }
  await saveLlmConfig(config);
  return viewOf(provider);
}

export async function removeLlmProvider(id: string): Promise<void> {
  const providerId = idSchema.parse(id);
  const config = loadLlmConfig();
  const providers = config.providers.filter(({ id }) => id !== providerId);
  if (providers.length === config.providers.length) return;
  await saveLlmConfig({ providers });
}

export async function setLlmProviderEnabled(id: string, enabled: boolean): Promise<void> {
  const providerId = idSchema.parse(id);
  const config = loadLlmConfig();
  const provider = config.providers.find(({ id }) => id === providerId);
  if (!provider) throw new Error(i18nT('core.provider_does_not_exist'));
  provider.enabled = enabled;
  await saveLlmConfig(config);
}

function customBaseUrl(url: string, api?: CustomApi) {
  const base = url.replace(/\/+$/, '');
  return api === 'anthropic-messages' ? base.replace(/\/v1$/, '') : base;
}

function modelListEndpoints(
  baseUrl: string,
  api?: CustomApi,
): { models: string; apiBase: string }[] {
  const base = customBaseUrl(baseUrl, api);
  if (api === 'anthropic-messages') return [{ models: base + '/v1/models', apiBase: base }];
  if (api === 'google-generative-ai') return [{ models: base + '/models', apiBase: base }];
  return /\/v\d+$/.test(base)
    ? [{ models: `${base}/models`, apiBase: base }]
    : [
        { models: `${base}/v1/models`, apiBase: `${base}/v1` },
        { models: `${base}/models`, apiBase: base },
      ];
}

function parseModelList(payload: unknown, api?: CustomApi): string[] | null {
  const source = Array.isArray(payload)
    ? payload
    : typeof payload === 'object' && payload !== null
      ? ((payload as { data?: unknown; models?: unknown }).data ??
        (payload as { models?: unknown }).models)
      : undefined;
  if (!Array.isArray(source)) return null;
  const ids = source
    .map((item) => {
      if (typeof item === 'string') return item;
      if (typeof item === 'object' && item !== null) {
        const { id, slug, name } = item as { id?: unknown; slug?: unknown; name?: unknown };
        if (api === 'google-generative-ai' && typeof name === 'string')
          return name.replace(/^models\//, '');
        return typeof id === 'string' ? id : typeof slug === 'string' ? slug : '';
      }
      return '';
    })
    .filter((id) => id && id.length <= 200);
  return [...new Set(ids)];
}

const VERIFY_TIMEOUT = 15000;

function verificationKey(input: { id?: string; apiKey?: string }): string {
  const key = input.apiKey?.trim();
  if (key || !input.id) return resolveProviderKey(key ?? '');
  return runtimeProviders().find(({ id }) => id === input.id)?.apiKey ?? '';
}

export async function verifyLlm(input: LlmVerifyInput): Promise<LlmVerifyResult> {
  const parsed = z
    .object({
      api: customApiSchema.optional(),
      id: idSchema.optional(),
      baseUrl: baseUrlSchema,
      apiKey: apiKeySchema.optional(),
    })
    .parse(input);
  const key = verificationKey(parsed);
  if (!key) return { ok: false, message: i18nT('core.please_fill_in_the') };
  const { baseUrl, api } = parsed;
  const headers: Record<string, string> =
    api === 'anthropic-messages'
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      : api === 'google-generative-ai'
        ? { 'x-goog-api-key': key }
        : { Authorization: 'Bearer ' + key };
  const typed = baseUrl.replace(/\/+$/, '');
  let unreachable = false;
  for (const { models: url, apiBase } of modelListEndpoints(baseUrl, api)) {
    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(VERIFY_TIMEOUT),
        headers,
      });
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          message: i18nT('core.invalid_key_or_no', { value0: response.status }),
        };
      }
      if (response.ok) {
        const models = parseModelList(await response.json().catch(() => null), api);
        if (models) {
          return {
            ok: true,
            message: models.length
              ? i18nT('core.connection_successful_models_found', {
                  value0: models.length,
                })
              : i18nT('core.connection_successful'),
            models,
            ...(apiBase !== typed ? { baseUrl: apiBase } : {}),
          };
        }
      }
    } catch {
      unreachable = true;
    }
  }
  return {
    ok: false,
    message: unreachable ? i18nT('core.unable_to_connect_to') : i18nT('core.the_address_did_not'),
  };
}

export async function verifyLlmModel(input: unknown): Promise<LlmVerifyResult> {
  const parsed = z
    .object({
      id: idSchema.optional(),
      api: customApiSchema.optional(),
      piProvider: piProviderSchema,
      baseUrl: baseUrlSchema.optional(),
      apiKey: apiKeySchema.optional(),
      model: modelIdSchema,
      settings: modelSettingsSchema.optional(),
    })
    .parse(input);
  const key = verificationKey(parsed);
  if (!key) return { ok: false, message: i18nT('core.please_fill_in_the') };
  const piProvider = parsed.piProvider ?? null;
  if (!piProvider && !parsed.baseUrl)
    return { ok: false, message: i18nT('core.please_fill_in_the_2') };
  const typed = customBaseUrl(parsed.baseUrl ?? '', parsed.api);
  const corrected =
    piProvider ||
    parsed.api === 'google-generative-ai' ||
    parsed.api === 'anthropic-messages' ||
    /\/v\d+$/.test(typed)
      ? undefined
      : (await verifyLlm({ baseUrl: typed, apiKey: key })).baseUrl;
  const correction = corrected ? { baseUrl: corrected } : {};
  const settings = parsed.settings ?? {};
  const effort = settings.effort ?? settings.effortLevels?.[0];
  try {
    const text = await verifyModel({
      api: parsed.api,
      piProvider,
      baseUrl: corrected ?? typed,
      apiKey: key,
      model: parsed.model,
      reasoning: Boolean(effort && effort !== 'none'),
    });
    return text.trim()
      ? { ok: true, message: i18nT('core.model_available'), ...correction }
      : {
          ok: false,
          message: i18nT('core.request_completed_but_no'),
          ...correction,
        };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '';
    const status = /^\s*(\d{3})\b/.exec(message)?.[1];
    return {
      ok: false,
      message: status
        ? i18nT('core.model_detection_failed_http', { value0: status })
        : i18nT('core.model_detection_failed_please'),

      ...correction,
    };
  }
}
