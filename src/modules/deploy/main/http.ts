import { hostPorts } from '../../../core/ports';
import type { SiteProvider } from '../contract';
import { networkFailure, platformFailure } from './errors';

export interface Endpoint {
  provider: SiteProvider;
  stage: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type ErrorReader = (body: unknown, text: string) => { code: string | null; message: string };

export function deadline(signal: AbortSignal | undefined, timeoutMs: number) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function send(
  endpoint: Endpoint,
  url: string,
  init: RequestInit,
  readError: ErrorReader,
): Promise<Response> {
  let response: Response;
  try {
    response = await hostPorts().network.fetch(url, {
      ...init,
      signal: deadline(endpoint.signal, endpoint.timeoutMs ?? 60_000),
    });
  } catch (error) {
    endpoint.signal?.throwIfAborted();
    throw networkFailure(endpoint.provider, endpoint.stage, error);
  }
  if (response.ok) return response;
  const text = await response.text().catch(() => '');
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const { code, message } = readError(body, text);
  throw platformFailure(
    endpoint.provider,
    endpoint.stage,
    response.status,
    code,
    message || text.slice(0, 2000) || `HTTP ${response.status}`,
  );
}

export async function json<T = unknown>(
  endpoint: Endpoint,
  url: string,
  init: RequestInit,
  readError: ErrorReader,
): Promise<T> {
  const response = await send(endpoint, url, init, readError);
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

export function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
