import { z } from 'zod';
import { defineContract } from './contract';

export const customApiSchema = z.enum([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
]);
export type CustomApi = z.infer<typeof customApiSchema>;

export const customApiOptions = {
  'openai-completions': {
    label: 'OpenAI Chat Completions',
    placeholder: 'https://api.example.com/v1',
  },
  'openai-responses': { label: 'OpenAI Responses', placeholder: 'https://api.example.com/v1' },
  'anthropic-messages': { label: 'Anthropic Messages', placeholder: 'https://api.example.com' },
  'google-generative-ai': { label: 'Gemini API', placeholder: 'https://api.example.com/v1beta' },
} satisfies Record<CustomApi, { label: string; placeholder: string }>;

export interface LlmModelSettings {
  contextWindow?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  effortLevels?: string[];
  effort?: string;
  firstEventTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export interface LlmProviderView {
  api?: CustomApi;
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  modelConfigs?: Record<string, LlmModelSettings>;
  piProvider: string | null;
  enabled: boolean;
}

export interface LlmSaveInput {
  api?: CustomApi;
  id?: string;
  name: string;
  baseUrl?: string;
  apiKey?: string;
  models: string[];
  modelConfigs?: Record<string, LlmModelSettings>;
  piProvider?: string | null;
}

export interface LlmVerifyInput {
  api?: CustomApi;
  id?: string;
  baseUrl: string;
  apiKey?: string;
}

export interface LlmVerifyResult {
  ok: boolean;
  message: string;
  models?: string[];
  baseUrl?: string;
}

export interface LlmCatalogModel {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  vision: boolean;
  effortLevels: string[];
}

export interface LlmCatalogProvider {
  id: string;
  name: string;
  baseUrl: string;
  models: LlmCatalogModel[];
}

const providerId = z.uuid();

export const llmContract = defineContract('llm', {
  catalog: { input: z.undefined(), output: z.custom<LlmCatalogProvider[]>() },
  list: { input: z.undefined(), output: z.custom<LlmProviderView[]>() },
  save: { input: z.custom<LlmSaveInput>(), output: z.custom<LlmProviderView>() },
  remove: { input: providerId, output: z.void() },
  setEnabled: { input: z.object({ id: providerId, enabled: z.boolean() }), output: z.void() },
  verify: {
    input: z.object({
      id: providerId.optional(),
      api: customApiSchema.optional(),
      baseUrl: z.string(),
      apiKey: z.string().optional(),
    }),
    output: z.custom<LlmVerifyResult>(),
  },
  verifyModel: {
    input: z.custom<{
      id?: string;
      api?: CustomApi;
      piProvider?: string | null;
      baseUrl?: string;
      apiKey?: string;
      model: string;
      settings?: LlmModelSettings;
    }>(),
    output: z.custom<LlmVerifyResult>(),
  },
});
