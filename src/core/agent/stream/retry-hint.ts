import type { ExtensionAPI, SettingsManager } from '@earendil-works/pi-coding-agent';

const RESET_HEADER =
  /^(?:x-)?ratelimit-reset(?:-(requests|tokens))?$|^[\w-]+-ratelimit-(unified|requests|tokens|input-tokens|output-tokens)-reset$/;
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
const DURATION_UNIT: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };

function decimal(value: string | undefined) {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : undefined;
}

function untilDate(value: string, now: number) {
  if (!/[a-z]{3}|\d{4}-\d{2}-\d{2}/i.test(value)) return;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : date - now;
}

function resetDelay(value: string, now: number) {
  const text = value.trim();
  if (!text) return undefined;
  const number = decimal(text);
  if (number !== undefined) {
    if (number >= 1e12) return number - now;
    if (number >= 1e9) return number * 1_000 - now;
    return number * 1_000;
  }
  const parts = [...text.matchAll(DURATION_PART)];
  if (parts.length > 0 && parts.map(([part]) => part).join('') === text.replace(/\s+/g, ''))
    return parts.reduce(
      (total, [, amount, unit]) =>
        total + Number(amount) * (DURATION_UNIT[unit?.toLowerCase() ?? ''] ?? 0),
      0,
    );
  return untilDate(text, now);
}

function requestedDelay(status: number, headers: Record<string, string>, now: number) {
  const fields = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value.trim()]),
  );
  const millis = decimal(fields.get('retry-after-ms'));
  if (millis !== undefined) return millis;
  const after = fields.get('retry-after');
  if (after) {
    const seconds = decimal(after);
    if (seconds !== undefined) return seconds * 1000;
    const date = untilDate(after, now);
    if (date !== undefined) return date;
  }
  if (status !== 429) return;
  const resetMs = decimal(fields.get('x-ratelimit-reset-ms'));
  if (resetMs !== undefined) return resetMs >= 1e12 ? resetMs - now : resetMs;
  let exhausted: number | undefined;
  let unknown: number | undefined;
  for (const [name, value] of fields) {
    if (!RESET_HEADER.test(name)) continue;
    const delay = resetDelay(value, now);
    if (delay === undefined || !Number.isFinite(delay)) continue;
    const remaining = decimal(fields.get(name.replace('-reset', '-remaining')));
    if (remaining === 0) exhausted = Math.max(exhausted ?? 0, delay);
    else if (remaining === undefined) unknown = Math.max(unknown ?? 0, delay);
  }
  return exhausted ?? unknown;
}

export function serverRetryDelayMs(
  status: number,
  headers: Record<string, string>,
  maxDelayMs: number,
  now = Date.now(),
): number | undefined {
  if (status < 400) return undefined;
  const delay = requestedDelay(status, headers, now);
  if (delay === undefined || Number.isNaN(delay)) return undefined;
  return Math.min(maxDelayMs, Math.max(0, Math.ceil(delay)));
}

const MESSAGE_RETRY_MINUTES =
  /(?:please\s+)?(?:try\s+again|retry)\s+(?:in|after)\s+(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)/i;
const MESSAGE_RETRY_SINGLE =
  /(?:please\s+)?(?:try\s+again|retry)\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|min(?:ute)?s?|m|hours?|hrs?|h)\b/i;
const MESSAGE_RETRY_DELAY = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i;

function messageDelayMs(text: string): number | undefined {
  const minutes = MESSAGE_RETRY_MINUTES.exec(text);
  if (minutes?.[1] && minutes[2]) return Number(minutes[1]) * 60_000 + Number(minutes[2]) * 1_000;
  const single = MESSAGE_RETRY_SINGLE.exec(text);
  if (single?.[1] && single[2]) {
    const unit = single[2].toLowerCase();
    const unitMs =
      unit.startsWith('ms') || unit.startsWith('millisecond')
        ? 1
        : unit.startsWith('h')
          ? 3_600_000
          : unit.startsWith('m')
            ? 60_000
            : 1_000;
    return Number(single[1]) * unitMs;
  }
  const delay = MESSAGE_RETRY_DELAY.exec(text);
  return delay?.[1] ? Number(delay[1]) * 1_000 : undefined;
}

export function messageRetryDelayMs(text: string, maxDelayMs: number): number | undefined {
  const delay = messageDelayMs(text);
  if (delay === undefined || !Number.isFinite(delay)) return undefined;
  return Math.min(maxDelayMs, Math.max(0, Math.ceil(delay)));
}

type RetryDelays = { baseDelayMs: number; maxAgentDelayMs: number };

export function followServerRetryDelay(
  api: ExtensionAPI,
  settings: SettingsManager,
  maxDelayMs: () => number,
) {
  let applied: (RetryDelays & { delayMs: number }) | undefined;
  const apply = (delayMs: number) => {
    const { baseDelayMs, maxAgentDelayMs } = settings.getRetrySettings();
    applied = { delayMs, baseDelayMs, maxAgentDelayMs };
    settings.applyOverrides({ retry: { baseDelayMs: delayMs, maxAgentDelayMs: delayMs } });
  };
  const restore = () => {
    const previous = applied;
    if (!previous) return;
    const current = settings.getRetrySettings();
    const value = (key: keyof RetryDelays) =>
      current[key] === previous.delayMs ? previous[key] : current[key];
    settings.applyOverrides({
      retry: { baseDelayMs: value('baseDelayMs'), maxAgentDelayMs: value('maxAgentDelayMs') },
    });
    applied = undefined;
  };
  api.on('before_provider_request', restore);
  api.on('after_provider_response', ({ status, headers }) => {
    restore();
    const delayMs = serverRetryDelayMs(status, headers, maxDelayMs());
    if (delayMs !== undefined) apply(delayMs);
  });
  api.on('agent_settled', restore);
  api.on('message_end', ({ message }) => {
    if (applied || message.role !== 'assistant' || message.stopReason !== 'error') return;
    const delay = message.diagnostics?.findLast(({ type }) => type === 'nisyro.model.failure')
      ?.details?.retryAfterMs;
    const delayMs =
      typeof delay === 'number'
        ? Math.min(delay, maxDelayMs())
        : messageRetryDelayMs(message.errorMessage ?? '', maxDelayMs());
    if (delayMs !== undefined) apply(delayMs);
  });
}
