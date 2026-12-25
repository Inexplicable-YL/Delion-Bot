import type { AssistantMessageEvent } from '@earendil-works/pi-ai';
export function isEffectiveOutputEvent(event: AssistantMessageEvent) {
  return 'delta' in event && event.delta.length > 0;
}
export function responseHeader(headers: Record<string, string>, name: string) {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}
export function parseGatewayServerTiming(value?: string) {
  if (!value) return;
  const times = new Map<string, number>();
  for (const entry of value.slice(0, 4096).split(',')) {
    const [metric, ...fields] = entry.trim().split(';');
    if (metric !== 'gw' && metric !== 'up') continue;
    const matches = fields.map((s) => s.trim()).filter((s) => /^dur=\d+(?:\.\d+)?$/.test(s));
    if (matches.length !== 1 || times.has(metric)) return;
    const time = Number(matches[0]?.slice(4));
    if (!Number.isFinite(time)) return;
    times.set(metric, time);
  }
  const gwMs = times.get('gw');
  if (gwMs !== undefined) return { gwMs, upMs: times.get('up') ?? 0 };
}
export function managedTransportMs(total: number, parts?: { gwMs: number; upMs: number }) {
  if (parts && parts.gwMs + parts.upMs <= total) return total - parts.gwMs - parts.upMs;
}
