import type { ExtensionAPI, SettingsManager } from '@earendil-works/pi-coding-agent';

const RESET_HEADER =
  /^(?:x-ratelimit-reset(?:-(?:requests|tokens))?|[\w-]+-ratelimit-(?:unified|requests|tokens)-reset)$/i;
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
const DURATION_UNIT: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };

function header(headers: Record<string, string>, name: string) {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

function untilDate(value: string, now: number) {
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : date - now;
}

function resetDelay(value: string, now: number) {
  const text = value.trim();
  if (!text) return undefined;
  const number = Number(text);
  if (Number.isFinite(number)) {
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
  const millis = Number(header(headers, 'retry-after-ms') ?? Number.NaN);
  if (Number.isFinite(millis)) return millis;
  const after = header(headers, 'retry-after')?.trim();
  if (after) {
    const seconds = Number(after);
    return Number.isFinite(seconds) ? seconds * 1_000 : untilDate(after, now);
  }
  if (status !== 429) return undefined;
  const resetMs = Number(header(headers, 'x-ratelimit-reset-ms') ?? Number.NaN);
  if (Number.isFinite(resetMs)) return resetMs;
  for (const [name, value] of Object.entries(headers)) {
    if (!RESET_HEADER.test(name)) continue;
    const delay = resetDelay(value, now);
    if (delay !== undefined) return delay;
  }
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
  /(?:please\s+)?(?:try\s+again|retry)\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|seconds?|secs?|s|m|min(?:ute)?s?)/i;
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
  api.on('after_provider_response', ({ status, headers }) => {
    restore();
    const delayMs = serverRetryDelayMs(status, headers, maxDelayMs());
    if (delayMs !== undefined) apply(delayMs);
  });
  api.on('agent_settled', restore);
  api.on('message_end', ({ message }) => {
    if (applied || message.role !== 'assistant' || message.stopReason !== 'error') return;
    const delayMs = message.errorMessage
      ? messageRetryDelayMs(message.errorMessage, maxDelayMs())
      : undefined;
    if (delayMs !== undefined) apply(delayMs);
  });
}
