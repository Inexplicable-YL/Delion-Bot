import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  feedbackDestination,
  validateImageMagic,
} from '../../../../../src/modules/chat/main/feedback/protocol';
import {
  initFeedbackUpload,
  parseRetryAfterMs,
} from '../../../../../src/modules/chat/main/feedback/uploader';

describe('feedback protocol and uploader', () => {
  it('resolves feedback destination from direct or telemetry env without respecting DNT', () => {
    expect(
      feedbackDestination({
        NISYRO_TELEMETRY_URL: 'https://telemetry.example.com/v1/usage',
        DO_NOT_TRACK: '1',
      }),
    ).toBe('https://telemetry.example.com/v1/feedback');
    expect(
      feedbackDestination({
        NISYRO_FEEDBACK_URL: 'http://127.0.0.1:8080/v1/feedback',
      }),
    ).toBe('http://127.0.0.1:8080/v1/feedback');
    expect(
      feedbackDestination({
        NISYRO_FEEDBACK_URL: 'http://insecure.example.com/v1/feedback',
      }),
    ).toBeNull();
  });

  it('validates image magic headers strictly', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(validateImageMagic('image/png', png)).toBe(true);
    expect(validateImageMagic('image/png', Buffer.from('not-png'))).toBe(false);
    expect(validateImageMagic('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
  });

  it('solves PoW challenges on init 428 responses', async () => {
    let calls = 0;
    const send: typeof fetch = async (_url, init) => {
      calls++;
      if (calls === 1) {
        return new Response('', { status: 428, headers: { 'X-Feedback-Difficulty': '4' } });
      }
      const headers = init?.headers as Record<string, string>;
      const nonce = headers['X-Feedback-Work'] ?? '';
      const digest = createHash('sha256')
        .update(String(init?.body))
        .update('\n')
        .update(nonce)
        .digest();
      expect(digest.readUInt16BE() >>> 12).toBe(0);
      return new Response(
        JSON.stringify({ status: 'uploading', received_chunks: [], missing_chunks: [0] }),
        { status: 201 },
      );
    };
    const res = await initFeedbackUpload(
      'http://127.0.0.1:8080/v1/feedback',
      {
        schema_version: 1,
        feedback_id: '11111111-1111-4111-8111-111111111111',
        total_size: 10,
        raw_size: 20,
        chunk_size: 1024,
        total_chunks: 1,
        payload_sha256: 'a'.repeat(64),
        raw_sha256: 'b'.repeat(64),
        encoding: 'gzip+json',
      },
      new AbortController(),
      send,
    );
    expect(calls).toBe(2);
    expect(res.kind).toBe('uploading');
  });

  it('parses Retry-After seconds', () => {
    expect(parseRetryAfterMs('5')).toBe(5000);
    expect(parseRetryAfterMs('999')).toBe(300_000);
  });
});
