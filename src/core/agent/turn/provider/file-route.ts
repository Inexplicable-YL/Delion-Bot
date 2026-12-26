import { hash } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';
export interface FileTransport {
  provider: string;
  origin: string;
  endpoint: string;
  referenceScheme: string;
  ttlSeconds: number;
  headers: Record<string, string>;
  fetch?: typeof fetch;
}
function permitted(settings: FileTransport, model: Model<Api>) {
  if (
    model.api !== 'anthropic-messages' ||
    model.provider !== settings.provider ||
    !Number.isFinite(settings.ttlSeconds) ||
    settings.ttlSeconds <= 0 ||
    !/^file:\/\/$/.test(settings.referenceScheme)
  )
    return false;
  try {
    const route = new URL(model.baseUrl);
    const target = new URL(settings.endpoint);
    return (
      route.protocol === 'https:' &&
      !route.username &&
      !route.password &&
      !route.hash &&
      target.protocol === 'https:' &&
      !target.username &&
      !target.password &&
      !target.hash &&
      route.origin === target.origin &&
      target.origin === settings.origin
    );
  } catch {
    return false;
  }
}

export function fileRoute(settings: FileTransport | undefined, model: Model<Api>) {
  if (!settings || !permitted(settings, model)) return;
  const config = { ...settings, headers: { ...settings.headers } };
  try {
    const headers = new Headers(config.headers);
    if (
      ['host', 'content-type', 'content-length', 'transfer-encoding', 'connection'].some((name) =>
        headers.has(name),
      )
    )
      return;
    const normalized: Array<[string, string]> = [];
    headers.forEach((value, key) => normalized.push([key, value]));
    const scope = hash(
      'sha256',
      JSON.stringify([
        model.api,
        model.provider,
        model.baseUrl,
        config.origin,
        config.endpoint,
        config.referenceScheme,
        config.ttlSeconds,
        normalized,
      ]),
    );
    return { config, scope };
  } catch {
    return;
  }
}
export type FileRoute = NonNullable<ReturnType<typeof fileRoute>>;
