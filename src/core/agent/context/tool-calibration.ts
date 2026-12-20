import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { SystemMessage } from '@earendil-works/pi-ai';
import type { ModelIdentity } from './model-switch';

type Route = ModelIdentity & { baseUrl?: string };
type Tools = NonNullable<SystemMessage['toolsAdded']>;
const diagnostics = channel('nisyro.agent.tool-calibration');

function fingerprint(model: Route, tools: Tools) {
  return createHash('sha256')
    .update(JSON.stringify([model.provider, model.api, model.baseUrl, model.id, tools]))
    .digest('hex');
}

export class ToolCalibration {
  private readonly values = new Map<string, number>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly retry = new Map<string, number>();

  read(model: Route, tools: Tools) {
    return this.values.size ? this.values.get(fingerprint(model, tools)) : undefined;
  }

  refresh(model: Route, tools: Tools, auth: () => Promise<string | undefined>) {
    if (
      !model.baseUrl ||
      !tools.length ||
      (model.api !== 'anthropic-messages' && model.api !== 'google-generative-ai')
    )
      return;
    const key = fingerprint(model, tools);
    const endpoint = JSON.stringify([model.provider, model.baseUrl, model.api, model.id]);
    if (this.values.has(key) || (this.retry.get(endpoint) ?? 0) > Date.now()) return;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const base = model.baseUrl.replace(/\/+$/, '');
    const messages = model.api === 'anthropic-messages';
    const route = messages
      ? base.replace(/\/v1$/, '') + '/v1/messages/count_tokens'
      : base + '/models/' + encodeURIComponent(model.id) + ':countTokens';
    const pending = auth()
      .then(async (apiKey) => {
        if (!apiKey) return;
        const signal = AbortSignal.timeout(5000);
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (messages) {
          headers['anthropic-version'] = '2023-06-01';
          headers['x-api-key'] = apiKey;
        } else headers['x-goog-api-key'] = apiKey;
        const count = async (include: boolean) => {
          const body = messages
            ? {
                model: model.id,
                messages: [{ role: 'user', content: 'Hi' }],
                ...(include && {
                  tools: tools.map(({ name, description, parameters }) => ({
                    name,
                    description,
                    input_schema: parameters,
                  })),
                }),
              }
            : {
                generateContentRequest: {
                  model: 'models/' + model.id,
                  contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
                  ...(include && {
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
              };
          const response = await fetch(route, {
            method: 'POST',
            headers,
            signal,
            redirect: 'error',
            body: JSON.stringify(body),
          });
          if (!response.ok) throw new Error('Token count unavailable');
          const result = (await response.json()) as { totalTokens?: number; input_tokens?: number };
          const tokens = messages ? result.input_tokens : result.totalTokens;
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
