import { createHash } from 'node:crypto';
import type { FeedbackReceipt } from './protocol';

export type InitResult =
  | { kind: 'completed'; receipt: FeedbackReceipt }
  | { kind: 'uploading'; receivedChunks: number[]; missingChunks: number[] }
  | { kind: 'conflict' }
  | { kind: 'drop'; error: string }
  | { kind: 'retry'; error: string; retryAfterMs?: number };

export type ChunkResult =
  | {
      kind: 'ack';
      chunkIndex: number;
      chunkSha256: string;
      receivedCount: number;
      receipt?: FeedbackReceipt;
    }
  | { kind: 'checksum'; error: string }
  | { kind: 'not_found' }
  | { kind: 'drop'; error: string }
  | { kind: 'retry'; error: string; retryAfterMs?: number };

export type CompleteResult =
  | { kind: 'completed'; receipt: FeedbackReceipt }
  | { kind: 'missing'; missingChunks: number[] }
  | { kind: 'not_found' }
  | { kind: 'drop'; error: string }
  | { kind: 'retry'; error: string; retryAfterMs?: number };

const permanentErrors = new Set([400, 401, 403, 405, 413, 415]);

function parseDifficulty(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const bits = Number(trimmed);
  if (!Number.isInteger(bits) || bits < 1 || bits > 16) return undefined;
  return bits;
}

export function parseRetryAfterMs(header: string | null): number | undefined {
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

async function solveProof(body: string, bits: number, signal: AbortSignal): Promise<string> {
  const seed = createHash('sha256').update(body).update('\n');
  const deadline = Date.now() + 2000;
  for (let nonce = 0; nonce < 1_000_000; nonce++) {
    if (nonce > 0 && nonce % 4096 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (nonce % 128 === 0 && (signal.aborted || Date.now() >= deadline)) break;
    const value = String(nonce);
    if (seed.copy().update(value).digest().readUInt16BE() >>> (16 - bits) === 0) return value;
  }
  throw new Error('pow_timeout');
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch (error) {
    void error;
    return {};
  }
}

export async function initFeedbackUpload(
  baseUrl: string,
  payload: {
    schema_version: 1;
    feedback_id: string;
    total_size: number;
    raw_size: number;
    chunk_size: number;
    total_chunks: number;
    payload_sha256: string;
    raw_sha256: string;
    encoding: 'gzip+json';
  },
  controller: AbortController,
  send: typeof fetch,
): Promise<InitResult> {
  const body = JSON.stringify(payload);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Nisyro',
  };
  let response = await send(`${baseUrl}/init`, {
    method: 'POST',
    headers,
    credentials: 'omit',
    redirect: 'error',
    signal,
    body,
  });
  if (response.status === 428) {
    await response.body?.cancel();
    const bits = parseDifficulty(response.headers.get('X-Feedback-Difficulty'));
    if (bits === undefined) return { kind: 'retry', error: 'pow_challenge_invalid' };
    try {
      headers['X-Feedback-Work'] = await solveProof(body, bits, signal);
    } catch (error) {
      void error;
      return { kind: 'retry', error: 'pow_failed' };
    }
    response = await send(`${baseUrl}/init`, {
      method: 'POST',
      headers,
      credentials: 'omit',
      redirect: 'error',
      signal,
      body,
    });
  }
  if (response.ok) {
    const data = await readJson(response);
    if (data.status === 'completed' && data.receipt) {
      return { kind: 'completed', receipt: data.receipt as FeedbackReceipt };
    }
    return {
      kind: 'uploading',
      receivedChunks: Array.isArray(data.received_chunks)
        ? data.received_chunks.filter((n): n is number => Number.isInteger(n))
        : [],
      missingChunks: Array.isArray(data.missing_chunks)
        ? data.missing_chunks.filter((n): n is number => Number.isInteger(n))
        : [],
    };
  }
  await response.body?.cancel();
  if (response.status === 409) return { kind: 'conflict' };
  if (permanentErrors.has(response.status))
    return { kind: 'drop', error: `http_${response.status}` };
  return {
    kind: 'retry',
    error: `http_${response.status}`,
    retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After')),
  };
}

export async function putFeedbackChunk(
  baseUrl: string,
  feedbackId: string,
  seq: number,
  payloadSha256: string,
  chunkSha256: string,
  bytes: Buffer,
  controller: AbortController,
  send: typeof fetch,
): Promise<ChunkResult> {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  const response = await send(`${baseUrl}/${feedbackId}/chunks/${seq}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Feedback-Payload-Sha256': payloadSha256,
      'X-Feedback-Chunk-Sha256': chunkSha256,
      'User-Agent': 'Nisyro',
    },
    credentials: 'omit',
    redirect: 'error',
    signal,
    body: new Uint8Array(bytes),
  });
  if (response.ok) {
    const data = await readJson(response);
    if (data.ack === true && data.chunk_index === seq && data.chunk_sha256 === chunkSha256) {
      return {
        kind: 'ack',
        chunkIndex: seq,
        chunkSha256,
        receivedCount: Number(data.received_count ?? 0),
        receipt: data.receipt as FeedbackReceipt | undefined,
      };
    }
    return { kind: 'retry', error: 'invalid_chunk_ack' };
  }
  await response.body?.cancel();
  if (response.status === 422) return { kind: 'checksum', error: 'chunk_checksum_mismatch' };
  if (response.status === 404) return { kind: 'not_found' };
  if (permanentErrors.has(response.status) || response.status === 409) {
    return { kind: 'drop', error: `http_${response.status}` };
  }
  return {
    kind: 'retry',
    error: `http_${response.status}`,
    retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After')),
  };
}

export async function completeFeedbackUpload(
  baseUrl: string,
  payload: {
    feedback_id: string;
    payload_sha256: string;
    raw_sha256: string;
    total_chunks: number;
  },
  controller: AbortController,
  send: typeof fetch,
): Promise<CompleteResult> {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  const response = await send(`${baseUrl}/${payload.feedback_id}/complete`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Nisyro',
    },
    credentials: 'omit',
    redirect: 'error',
    signal,
    body: JSON.stringify(payload),
  });
  if (response.ok) {
    const data = await readJson(response);
    if (data.status === 'completed' && data.receipt) {
      return { kind: 'completed', receipt: data.receipt as FeedbackReceipt };
    }
    return { kind: 'retry', error: 'invalid_complete_response' };
  }
  if (response.status === 409) {
    const data = await readJson(response);
    if (data.error === 'missing_chunks' && Array.isArray(data.missing_chunks)) {
      return {
        kind: 'missing',
        missingChunks: data.missing_chunks.filter((n): n is number => Number.isInteger(n)),
      };
    }
    return { kind: 'drop', error: 'conflict' };
  }
  await response.body?.cancel();
  if (response.status === 404) return { kind: 'not_found' };
  if (permanentErrors.has(response.status) || response.status === 422) {
    return { kind: 'drop', error: `http_${response.status}` };
  }
  return {
    kind: 'retry',
    error: `http_${response.status}`,
    retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After')),
  };
}
