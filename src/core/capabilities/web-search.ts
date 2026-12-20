import { t as i18nT } from '../protocol/i18n';
import { withWebTimeout } from './web-timeout';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  WebSearchEntry,
  WebSearchEntrySummary,
  WebSearchKeySource,
} from '../protocol/capabilities';
import { hostPorts } from '../ports';
import { loadLlmConfig } from '../agent/model/llm-config';
import { readDisabledTools, setBuiltinCapabilities } from './tools';
import { searchDeepSeek } from './deepseek';

const CONFIG_KEY = 'web-search-api';
const ENTRY_LIMIT = 16;

const headerKeySchema = z.string().regex(/^[\w!#$%&'*+\-.^`|~]{1,128}$/);
const headersSchema = z
  .record(headerKeySchema, z.string().min(1).max(2048))
  .refine((headers) => Object.keys(headers).length <= 32, 'core.up_to_32_custom');

const bodySchema = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((body) => {
    try {
      JSON.parse(fillBody(body, 'q', 5));
      return true;
    } catch {
      return false;
    }
  }, 'core.the_request_body_must');

const nameSchema = z.string().trim().min(1).max(64);
const uuid = z.string().uuid();

const webSearchEntrySchema = z.discriminatedUnion('provider', [
  z
    .object({
      id: uuid,
      name: nameSchema,
      provider: z.literal('brave'),
      apiKey: z.string().trim().min(1).max(256),
    })
    .strict(),
  z
    .object({
      id: uuid,
      name: nameSchema,
      provider: z.literal('google'),
      apiKey: z.string().trim().min(1).max(256),
      cx: z.string().trim().min(1).max(128),
    })
    .strict(),
  z
    .object({
      id: uuid,
      name: nameSchema,
      provider: z.literal('custom'),
      url: z.string().url().max(2048),
      body: bodySchema.optional(),
      headers: headersSchema.optional(),
    })
    .strict(),
  z
    .object({
      id: uuid,
      name: nameSchema,
      provider: z.literal('deepseek'),
      apiKey: z.string().trim().min(1).max(256),
      useForFetch: z.boolean(),
    })
    .strict(),
]);

export const webSearchEntryInputSchema = z.discriminatedUnion('provider', [
  z
    .object({
      id: uuid.optional(),
      name: nameSchema,
      provider: z.literal('brave'),
      apiKey: z.string().trim().min(1).max(256),
    })
    .strict(),
  z
    .object({
      id: uuid.optional(),
      name: nameSchema,
      provider: z.literal('google'),
      apiKey: z.string().trim().min(1).max(256),
      cx: z.string().trim().min(1).max(128),
    })
    .strict(),
  z
    .object({
      id: uuid.optional(),
      name: nameSchema,
      provider: z.literal('custom'),
      url: z.string().url().max(2048),
      body: bodySchema.optional(),
      headers: headersSchema.optional(),
    })
    .strict(),
  z
    .object({
      id: uuid.optional(),
      name: nameSchema,
      provider: z.literal('deepseek'),
      apiKey: z.string().trim().min(1).max(256),
      useForFetch: z.boolean(),
    })
    .strict(),
]);

const registrySchema = z
  .object({
    providers: z.array(webSearchEntrySchema).max(ENTRY_LIMIT),
    selectedId: uuid.nullable(),
  })
  .strict();

interface Registry {
  providers: WebSearchEntry[];
  selectedId: string | null;
}

function readRegistry(): Registry {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(CONFIG_KEY) as { value: string } | undefined;
  if (!row) return { providers: [], selectedId: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return { providers: [], selectedId: null };
  }
  const current = registrySchema.safeParse(parsed);
  return current.success ? current.data : { providers: [], selectedId: null };
}

function writeRegistry(registry: Registry): void {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(CONFIG_KEY, JSON.stringify(registrySchema.parse(registry)));
}

export function listWebSearchEntries(): WebSearchEntry[] {
  return readRegistry().providers;
}

export function readWebSearchConfig(): WebSearchEntry | null {
  const { providers, selectedId } = readRegistry();
  return providers.find(({ id }) => id === selectedId) ?? null;
}

export function saveWebSearchEntry(
  input: z.infer<typeof webSearchEntryInputSchema>,
): WebSearchEntry[] {
  const registry = readRegistry();
  const exists = input.id != null && registry.providers.some(({ id }) => id === input.id);
  if (input.id != null && !exists) throw new Error(i18nT('core.the_search_service_configuration'));
  if (!exists && registry.providers.length >= ENTRY_LIMIT)
    throw new Error(i18nT('core.there_are_at_most', { value0: ENTRY_LIMIT }));
  const saved = { ...input, id: input.id ?? randomUUID() } as WebSearchEntry;
  const providers = exists
    ? registry.providers.map((item) => (item.id === saved.id ? saved : item))
    : [...registry.providers, saved];
  writeRegistry({ providers, selectedId: exists ? registry.selectedId : saved.id });
  if (!exists) setBuiltinCapabilities(['web_search'], true);
  return providers;
}

export function removeWebSearchEntry(id: string): WebSearchEntry[] {
  const registry = readRegistry();
  const providers = registry.providers.filter((item) => item.id !== id);
  const selectedId = registry.selectedId === id ? (providers[0]?.id ?? null) : registry.selectedId;
  writeRegistry({ providers, selectedId });
  if (selectedId === null) setBuiltinCapabilities(['web_search'], false);
  return providers;
}

export function listWebSearchOptions(): {
  entries: WebSearchEntrySummary[];
  selectedId: string | null;
} {
  const { providers, selectedId } = readRegistry();
  return {
    entries: providers.map(({ id, name, provider }) => ({ id, name, provider })),
    selectedId:
      !readDisabledTools().has('web_search') && providers.some(({ id }) => id === selectedId)
        ? selectedId
        : null,
  };
}

export function selectWebSearchEntry(id: string | null): void {
  if (id === null) {
    writeRegistry({ ...readRegistry(), selectedId: null });
    setBuiltinCapabilities(['web_search'], false);
    return;
  }
  const registry = readRegistry();
  if (!registry.providers.some((item) => item.id === id))
    throw new Error(i18nT('core.the_search_service_configuration'));
  writeRegistry({ ...registry, selectedId: id });
  setBuiltinCapabilities(['web_search'], true);
}

function isDeepSeekEndpoint(baseUrl: string): boolean {
  try {
    return /(^|\.)api\.deepseek\.com$/i.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export function listWebSearchKeySources(): WebSearchKeySource[] {
  return loadLlmConfig()
    .providers.filter((provider) => provider.apiKey && isDeepSeekEndpoint(provider.baseUrl))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled))
    .map(({ id, name }) => ({ id, name }));
}

export function readWebSearchKey(providerId: string): string | null {
  const provider = loadLlmConfig().providers.find(({ id }) => id === providerId);
  return provider?.apiKey && isDeepSeekEndpoint(provider.baseUrl) ? provider.apiKey : null;
}

interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function searchError(status: number): Error {
  if (status === 401 || status === 403)
    return new Error(
      `Search service authentication failed (HTTP ${status}); check the API key or endpoint configuration`,
    );
  return new Error(`Search failed (HTTP ${status})`);
}

const compact = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

async function searchBrave(
  query: string,
  count: number,
  freshness: string | undefined,
  apiKey: string,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const params = new URLSearchParams({ q: query, count: String(count) });
  if (freshness) params.set('freshness', freshness);
  const response = await fetch(
    `https://api.search.brave.com/res/v1/llm/context?${params.toString()}`,
    {
      headers: { accept: 'application/json', 'x-subscription-token': apiKey },
      signal,
    },
  );
  if (!response.ok) throw searchError(response.status);
  const payload = (await response.json()) as {
    grounding?: {
      generic?: { url?: string | null; title?: string | null; snippets?: string[] }[];
      map?: { url?: string | null; title?: string | null; snippets?: string[] }[];
      poi?: { url?: string | null; title?: string | null; snippets?: string[] } | null;
    };
  };
  const groups = [
    ...(payload.grounding?.generic ?? []),
    ...(payload.grounding?.map ?? []),
    ...(payload.grounding?.poi ? [payload.grounding.poi] : []),
  ];

  return groups.flatMap((item) =>
    item.url
      ? [
          {
            url: item.url,
            title: compact(item.title) || item.url,
            snippet: compact((item.snippets ?? []).join(' ')),
          },
        ]
      : [],
  );
}

async function searchGoogle(
  query: string,
  count: number,
  apiKey: string,
  cx: string,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const params = new URLSearchParams({ key: apiKey, cx, q: query, num: String(count) });
  const response = await fetch(`https://www.googleapis.com/customsearch/v1?${params.toString()}`, {
    headers: { accept: 'application/json' },
    signal,
  });
  if (!response.ok) throw searchError(response.status);
  const payload = (await response.json()) as {
    items?: { title?: string | null; link?: string | null; snippet?: string | null }[];
  };
  return (payload.items ?? []).flatMap((item) =>
    item.link
      ? [
          {
            url: item.link,
            title: compact(item.title) || item.link,
            snippet: compact(item.snippet),
          },
        ]
      : [],
  );
}

function fillBody(body: string, query: string, count: number): string {
  return body.replace(/\{(query|count)\}/g, (_, field: string) =>
    field === 'query' ? JSON.stringify(query).slice(1, -1) : String(count),
  );
}

const RESULT_PATHS = [
  'results',
  'organic_results',
  'organic',
  'items',
  'data',
  'web.results',
  'webPages.value',
  'data.webPages.value',
  'data.results',
  'data.items',
];

const URL_FIELDS = ['url', 'link', 'href'];
const TITLE_FIELDS = ['title', 'name'];
const SNIPPET_FIELDS = ['content', 'snippet', 'description', 'summary', 'text'];

function pickText(item: Record<string, unknown>, fields: string[]): string | undefined {
  for (const field of fields) {
    const value = item[field];
    if (typeof value === 'string') return value;
  }
}

function readResults(payload: unknown): WebSearchResult[] {
  const list = RESULT_PATHS.map((path) =>
    path
      .split('.')
      .reduce<unknown>(
        (value, key) =>
          value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined,
        payload,
      ),
  ).find(Array.isArray);
  if (!list) {
    const keys = payload && typeof payload === 'object' ? Object.keys(payload).join(', ') : '';
    throw new Error(
      `Unrecognized search results: the top-level fields are ${keys || '(none)'}, and a results array is required`,
    );
  }
  return list.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const url = pickText(record, URL_FIELDS);
    if (!url) return [];
    return [
      {
        url,
        title: compact(pickText(record, TITLE_FIELDS)) || url,
        snippet: compact(pickText(record, SNIPPET_FIELDS)),
      },
    ];
  });
}

async function searchCustomEndpoint(
  query: string,
  count: number,
  endpoint: string,
  body: string | undefined,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const templated = endpoint
    .replaceAll('{query}', encodeURIComponent(query))
    .replaceAll('{count}', String(count));
  const url =
    body || endpoint.includes('{query}')
      ? templated
      : `${templated}${templated.includes('?') ? '&' : '?'}${new URLSearchParams({ q: query, format: 'json' }).toString()}`;
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? fillBody(body, query, count) : undefined,
    signal,
  });
  if (!response.ok) throw searchError(response.status);
  const payload = (await response.json()) as {
    unresponsive_engines?: (string | [string, string])[];
  };
  const results = readResults(payload);
  if (results.length === 0 && (payload.unresponsive_engines?.length ?? 0) > 0) {
    const engines = payload
      .unresponsive_engines!.map((entry) => (Array.isArray(entry) ? entry[0] : entry))
      .filter(Boolean);
    throw new Error(
      `All search engines for the service were unresponsive (${engines.join(', ')}); check the instance configuration`,
    );
  }
  return results;
}

export async function webSearch(
  query: string,
  count = 5,
  freshness?: string,
  signal?: AbortSignal,
) {
  const config = readWebSearchConfig();
  if (!config)
    throw new Error(
      'No search service is selected. Choose one in the chat composer, or configure it in Settings › Built-in capabilities under Network.',
    );
  return withWebTimeout(signal, async (signal) => {
    const results =
      config.provider === 'brave'
        ? await searchBrave(query, count, freshness, config.apiKey, signal)
        : config.provider === 'google'
          ? await searchGoogle(query, count, config.apiKey, config.cx, signal)
          : config.provider === 'deepseek'
            ? await searchDeepSeek(query, count, config.apiKey, signal)
            : await searchCustomEndpoint(
                query,
                count,
                config.url,
                config.body,
                config.headers,
                signal,
              );
    return { query, provider: config.provider, results: results.slice(0, count) };
  });
}
