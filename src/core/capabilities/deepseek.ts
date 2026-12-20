import { t as i18nT } from '../protocol/i18n';
import { withWebTimeout } from './web-timeout';
const BASE_URL = 'https://api.deepseek.com';

export class DeepSeekError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function post<T>(
  path: string,
  body: unknown,
  apiKey: string,
  signal?: AbortSignal,
): Promise<T> {
  return withWebTimeout(signal, async (signal) => {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new DeepSeekError(
        response.status,
        i18nT('core.deepseek_request_failed_http', {
          value0: response.status,
          value1: detail ? `：${detail.slice(0, 200)}` : '',
        }),
      );
    }
    return (await response.json()) as T;
  });
}

const compact = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

export interface DeepSeekSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export async function searchDeepSeek(
  query: string,
  count: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<DeepSeekSearchHit[]> {
  const payload = await post<{
    results?: {
      title?: string | null;
      url?: string | null;
      summary?: string | null;
    }[];
  }>('/v1/tools/search', { query, count }, apiKey, signal);
  return (payload.results ?? [])
    .flatMap((item) =>
      item.url
        ? [
            {
              url: item.url,
              title: compact(item.title) || item.url,
              snippet: compact(item.summary),
            },
          ]
        : [],
    )
    .slice(0, count);
}

export async function fetchDeepSeek(
  url: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<{ title: string | null; text: string }> {
  const payload = await post<{ title?: string | null; content?: string | null }>(
    '/v1/tools/fetch',
    { url },
    apiKey,
    signal,
  );
  return { title: compact(payload.title) || null, text: payload.content ?? '' };
}
