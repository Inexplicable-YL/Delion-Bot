import { createHash } from 'node:crypto';

export type UploadOutcome =
  | { kind: 'ok'; difficulty?: number }
  | { kind: 'drop' }
  | { kind: 'retry'; retryAfterMs?: number; cooldownMs?: number; difficulty?: number };

const permanentClientErrors = new Set([400, 401, 403, 404, 405, 413, 415, 422]);

async function proof(body: string, bits: number, signal: AbortSignal): Promise<string> {
  const seed = createHash('sha256').update(body).update('\n');
  const deadline = Date.now() + 1000;
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    if (nonce > 0 && nonce % 4096 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (nonce % 128 === 0 && (signal.aborted || Date.now() >= deadline)) break;
    const value = String(nonce);
    if (seed.copy().update(value).digest().readUInt16BE() >>> (16 - bits) === 0) return value;
  }
  throw new Error('work');
}

export function parseDifficulty(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const bits = Number(trimmed);
  if (!Number.isInteger(bits) || bits < 1 || bits > 16) return undefined;
  return bits;
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return undefined;
    return Math.min(300_000, Math.max(1_000, seconds * 1_000));
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(300_000, Math.max(1_000, timestamp - Date.now()));
}

export async function upload(
  url: string,
  body: string,
  controller: AbortController,
  send: typeof fetch,
  cachedDifficulty?: number,
): Promise<UploadOutcome> {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Nisyro',
  };
  let difficulty =
    cachedDifficulty !== undefined &&
    Number.isInteger(cachedDifficulty) &&
    cachedDifficulty >= 1 &&
    cachedDifficulty <= 16
      ? cachedDifficulty
      : undefined;
  if (difficulty !== undefined) {
    try {
      headers['X-Usage-Work'] = await proof(body, difficulty, signal);
    } catch (error) {
      void error;
      return { kind: 'retry', difficulty };
    }
  }
  const post = () =>
    send(url, { method: 'POST', headers, credentials: 'omit', redirect: 'error', signal, body });
  let response = await post();
  await response.body?.cancel();
  if (response.status === 428) {
    const bits = parseDifficulty(response.headers.get('X-Usage-Difficulty'));
    if (bits === undefined) return { kind: 'retry' };
    difficulty = bits;
    try {
      headers['X-Usage-Work'] = await proof(body, bits, signal);
    } catch (error) {
      void error;
      return { kind: 'retry', difficulty };
    }
    response = await post();
    await response.body?.cancel();
    if (response.status === 428) {
      const nextBits = parseDifficulty(response.headers.get('X-Usage-Difficulty')) ?? bits;
      return { kind: 'retry', difficulty: nextBits };
    }
  }
  if (response.ok) return { kind: 'ok', difficulty };
  if (permanentClientErrors.has(response.status)) return { kind: 'drop' };
  if (response.status === 429 || response.status === 503) {
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'));
    return { kind: 'retry', retryAfterMs, cooldownMs: retryAfterMs, difficulty };
  }
  return { kind: 'retry', difficulty };
}
