import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { SystemMessage } from '@earendil-works/pi-ai';
import type { ModelIdentity } from './model-switch';

type Route = ModelIdentity & { baseUrl?: string };
type Tools = NonNullable<SystemMessage['toolsAdded']>;
const diagnostics = channel('nisyro.agent.tool-calibration');

const chatTokenizerPaths = new Map([
  ['open.bigmodel.cn', '/tokenizer'],
  ['api.z.ai', '/tokenizer'],
  ['api.moonshot.ai', '/tokenizers/estimate-token-count'],
  ['api.moonshot.cn', '/tokenizers/estimate-token-count'],
]);

function fingerprint(model: Route, tools: Tools) {
  return createHash('sha256')
    .update(JSON.stringify([model.provider, model.api, model.baseUrl, model.id, tools]))
    .digest('hex');
}

function endpointRoot(base: string) {
  return base.replace(/\/(?:chat\/completions|responses)$/, '');
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function numberAt(payload: unknown, path: readonly string[]) {
  let value = payload;
  for (const key of path) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === 'number' ? value : undefined;
}

interface TokenCountRoute {
  url: string;
  headers: (apiKey: string) => Record<string, string>;
  body: (tools: Tools | undefined) => unknown;
  tokens: (payload: unknown) => number | undefined;
}

function tokenCountRoute(model: Route): TokenCountRoute | undefined {
  if (!model.baseUrl) return undefined;
  const base = model.baseUrl.replace(/\/+$/, '');
  const root = endpointRoot(base);
  const bearer = (apiKey: string) => ({
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
  });
  if (model.api === 'anthropic-messages')
    return {
      url: base.replace(/\/v1$/, '') + '/v1/messages/count_tokens',
      headers: (apiKey) => ({
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'x-api-key': apiKey,
      }),
      body: (tools) => ({
        model: model.id,
        messages: [{ role: 'user', content: 'Hi' }],
        ...(tools && {
          tools: tools.map(({ name, description, parameters }) => ({
            name,
            description,
            input_schema: parameters,
          })),
        }),
      }),
      tokens: (payload) => numberAt(payload, ['input_tokens']),
    };
  if (model.api === 'google-generative-ai')
    return {
      url: base + '/models/' + encodeURIComponent(model.id) + ':countTokens',
      headers: (apiKey) => ({ 'content-type': 'application/json', 'x-goog-api-key': apiKey }),
      body: (tools) => ({
        generateContentRequest: {
          model: 'models/' + model.id,
          contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
          ...(tools && {
            tools: [
              {
                functionDeclarations: tools.map(({ name, description, parameters }) => ({
                  name,
                  description,
                  parametersJsonSchema: parameters,
                })),
              },
            ],
          }),
        },
      }),
      tokens: (payload) => numberAt(payload, ['totalTokens']),
    };
  if (model.api === 'openai-responses')
    return {
      url: root + '/responses/input_tokens',
      headers: bearer,
      body: (tools) => ({
        model: model.id,
        input: [{ role: 'user', content: 'Hi' }],
        ...(tools && {
          tools: tools.map(({ name, description, parameters }) => ({
            type: 'function',
            name,
            description,
            parameters,
          })),
        }),
      }),
      tokens: (payload) => numberAt(payload, ['input_tokens']),
    };
  const tokenizerPath = chatTokenizerPaths.get(hostOf(base));
  if (model.api !== 'openai-completions' || !tokenizerPath) return undefined;
  return {
    url: root + tokenizerPath,
    headers: bearer,
    body: (tools) => ({
      model: model.id,
      messages: [{ role: 'user', content: 'Hi' }],
      ...(tools && {
        tools: tools.map(({ name, description, parameters }) => ({
          type: 'function',
          function: { name, description, parameters },
        })),
      }),
    }),
    tokens: (payload) =>
      numberAt(payload, ['usage', 'total_tokens']) ?? numberAt(payload, ['data', 'total_tokens']),
  };
}

export class ToolCalibration {
  private readonly values = new Map<string, number>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly retry = new Map<string, number>();

  read(model: Route, tools: Tools) {
    return this.values.size ? this.values.get(fingerprint(model, tools)) : undefined;
  }

  refresh(model: Route, tools: Tools, auth: () => Promise<string | undefined>) {
    const target = tokenCountRoute(model);
    if (!target || !tools.length) return;
    const key = fingerprint(model, tools);
    const endpoint = JSON.stringify([model.provider, model.baseUrl, model.api, model.id]);
    if (this.values.has(key) || (this.retry.get(endpoint) ?? 0) > Date.now()) return;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const pending = auth()
      .then(async (apiKey) => {
        if (!apiKey) return;
        const headers = target.headers(apiKey);
        const signal = AbortSignal.timeout(5000);
        const count = async (include: boolean) => {
          const response = await fetch(target.url, {
            method: 'POST',
            headers,
            signal,
            redirect: 'error',
            body: JSON.stringify(target.body(include ? tools : undefined)),
          });
          if (!response.ok) throw new Error('Token count unavailable');
          const tokens = target.tokens(await response.json());
          if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 0)
            throw new Error('Invalid token count');
          return tokens;
        };
        const marginal = (await count(true)) - (await count(false));
        if (marginal <= 0) throw new Error('No tool token count');
        this.values.set(key, marginal);
        if (this.values.size > 32) this.values.delete(this.values.keys().next().value!);
        this.retry.delete(endpoint);
        diagnostics.publish({ api: model.api, tools: tools.length, tokens: marginal });
      })
      .catch(() => {
        this.retry.set(endpoint, Date.now() + 60000);
        diagnostics.publish({ api: model.api, tools: tools.length, unavailable: true });
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, pending);
    return pending;
  }
}
