import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export const feedbackSchemaVersion = 1;
export const feedbackChunkSize = 128 * 1024;
export const maxFeedbackCompressedBytes = 32 * 1024 * 1024;
export const maxFeedbackRawBytes = 64 * 1024 * 1024;
export const maxFeedbackChunks = 256;
export const maxFeedbackDescriptionLength = 1000;
export const maxFeedbackContactLength = 200;
export const maxFeedbackImages = 6;
export const maxFeedbackImageBytes = 5 * 1024 * 1024;
export const allowedFeedbackImageMimes = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export type FeedbackImageMime = (typeof allowedFeedbackImageMimes)[number];

export interface FeedbackReceipt {
  receipt_id: string;
  feedback_id: string;
  payload_sha256: string;
  raw_sha256: string;
  chunks_received: number;
  accepted_at: string;
  receipt_mac: string;
}

export interface FeedbackAppMeta {
  version: string;
  platform: string;
  arch: string;
  os_release: string;
  locale: string;
}

export interface FeedbackScreenshotPayload {
  index: number;
  name: string;
  mime_type: FeedbackImageMime;
  size_bytes: number;
  sha256: string;
  data_base64: string;
}

export interface FeedbackWirePayload {
  schema_version: 1;
  feedback_id: string;
  created_at: string;
  description: string;
  contact: string;
  app: FeedbackAppMeta;
  session: {
    id: string;
    title: string;
    project_id: string;
    project_name: string;
    kind: 'normal' | 'project';
    is_remote: boolean;
    cwd: string;
    provider: string;
    model: string;
    effort: string;
    permission_mode: string;
    total_turns: number;
    included_turns: number;
  };
  turns: unknown[];
  screenshots: FeedbackScreenshotPayload[];
}

export interface FeedbackChunk {
  index: number;
  sha256: string;
  bytes: Buffer;
}

export interface PackedFeedback {
  rawSize: number;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  payloadSha256: string;
  rawSha256: string;
  chunks: FeedbackChunk[];
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function isAllowedFeedbackUrl(value: string): URL | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return null;
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) return null;
  return url;
}

export function feedbackDestination(env: NodeJS.ProcessEnv): string | null {
  const direct = env.NISYRO_FEEDBACK_URL?.trim();
  if (direct) {
    const url = isAllowedFeedbackUrl(direct);
    if (!url) return null;
    if (
      url.pathname === '/' ||
      url.pathname === '/v1/feedback' ||
      url.pathname === '/v1/feedback/'
    ) {
      return `${url.origin}/v1/feedback`;
    }
    return null;
  }
  const telemetry = env.NISYRO_TELEMETRY_URL?.trim();
  if (telemetry) {
    const url = isAllowedFeedbackUrl(telemetry);
    if (!url) return null;
    return `${url.origin}/v1/feedback`;
  }
  return null;
}

export function validateImageMagic(mimeType: string, bytes: Buffer): boolean {
  if (bytes.length === 0 || bytes.length > maxFeedbackImageBytes) return false;
  if (mimeType === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    );
  }
  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/gif') {
    if (bytes.length < 6) return false;
    const head = bytes.subarray(0, 6).toString('ascii');
    return head === 'GIF87a' || head === 'GIF89a';
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function packFeedbackPayload(
  payload: FeedbackWirePayload,
  chunkSize = feedbackChunkSize,
): PackedFeedback {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  if (raw.length === 0 || raw.length > maxFeedbackRawBytes) {
    throw new Error('feedback_payload_too_large');
  }
  const compressed = gzipSync(raw, { level: 6 });
  if (compressed.length === 0 || compressed.length > maxFeedbackCompressedBytes) {
    throw new Error('feedback_compressed_too_large');
  }
  const chunks: FeedbackChunk[] = [];
  for (let offset = 0, index = 0; offset < compressed.length; offset += chunkSize, index++) {
    const slice = Buffer.from(
      compressed.subarray(offset, Math.min(offset + chunkSize, compressed.length)),
    );
    chunks.push({ index, sha256: sha256Hex(slice), bytes: slice });
  }
  if (chunks.length < 1 || chunks.length > maxFeedbackChunks) {
    throw new Error('feedback_chunk_count_exceeded');
  }
  return {
    rawSize: raw.length,
    totalSize: compressed.length,
    chunkSize,
    totalChunks: chunks.length,
    payloadSha256: sha256Hex(compressed),
    rawSha256: sha256Hex(raw),
    chunks,
  };
}

export function verifyFeedbackReceipt(
  expected: {
    id: string;
    payloadSha256: string;
    rawSha256: string;
    totalChunks: number;
  },
  receipt: unknown,
): receipt is FeedbackReceipt {
  if (!receipt || typeof receipt !== 'object') return false;
  const r = receipt as Record<string, unknown>;
  return (
    typeof r.receipt_id === 'string' &&
    r.receipt_id.length > 0 &&
    r.feedback_id === expected.id &&
    r.payload_sha256 === expected.payloadSha256 &&
    r.raw_sha256 === expected.rawSha256 &&
    r.chunks_received === expected.totalChunks &&
    typeof r.accepted_at === 'string' &&
    r.accepted_at.length > 0 &&
    typeof r.receipt_mac === 'string' &&
    /^[0-9a-f]{64}$/.test(r.receipt_mac)
  );
}
