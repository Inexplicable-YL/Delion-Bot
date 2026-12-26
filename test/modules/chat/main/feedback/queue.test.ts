import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { FeedbackWirePayload } from '../../../../../src/modules/chat/main/feedback/protocol';
import { FeedbackQueue } from '../../../../../src/modules/chat/main/feedback/queue';

const dirs: string[] = [];

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nisyro-fb-test-'));
  dirs.push(dir);
  return join(dir, 'feedback.db');
}

function sha256(buf: Uint8Array | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makePayload(id: string): FeedbackWirePayload {
  const noisy = Array.from({ length: 40 }, (_, i) => sha256(`block-${i}`)).join('');
  return {
    schema_version: 1,
    feedback_id: id,
    created_at: '2026-12-26T12:00:00Z',
    description: 'Issue description',
    contact: 'a@example.com',
    app: { version: '1.0.0', platform: 'win32', arch: 'x64', os_release: '10', locale: 'zh-CN' },
    session: {
      id: '00000000-0000-4000-8000-000000000001',
      title: 'Test',
      project_id: '',
      project_name: '',
      kind: 'normal',
      is_remote: false,
      cwd: '',
      provider: 'anthropic',
      model: 'claude',
      effort: '',
      permission_mode: 'auto-approval',
      total_turns: 1,
      included_turns: 1,
    },
    turns: [{ turnId: 't1', entries: [{ text: noisy }] }],
    screenshots: [],
  };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('FeedbackQueue', () => {
  it('uploads chunks, recovers missing chunk on 409, verifies receipt, and deletes local chunks', async () => {
    const dbPath = tempDb();
    const id = '11111111-1111-4111-8111-111111111111';
    const received = new Map<number, Buffer>();
    let payloadHash = '';
    let rawHash = '';
    let totalChunks = 0;
    let droppedOnce = false;
    let corruptOnce = false;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/init')) {
        const body = JSON.parse(String(init?.body)) as {
          payload_sha256: string;
          raw_sha256: string;
          total_chunks: number;
        };
        payloadHash = body.payload_sha256;
        rawHash = body.raw_sha256;
        totalChunks = body.total_chunks;
        return new Response(
          JSON.stringify({
            status: 'uploading',
            feedback_id: id,
            received_chunks: [...received.keys()],
            missing_chunks: Array.from({ length: totalChunks }, (_, i) => i).filter(
              (i) => !received.has(i),
            ),
          }),
          { status: 201 },
        );
      }
      const chunkMatch = /\/chunks\/(\d+)$/.exec(url);
      if (chunkMatch) {
        const seq = Number(chunkMatch[1]);
        const headers = init?.headers as Record<string, string>;
        const chunkHash = headers['X-Feedback-Chunk-Sha256']!;
        if (seq === 0 && !corruptOnce) {
          corruptOnce = true;
          return new Response(JSON.stringify({ error: 'chunk_checksum_mismatch' }), {
            status: 422,
          });
        }
        const bytes = Buffer.from(init?.body as Uint8Array);
        if (seq === 1 && !droppedOnce) {
          droppedOnce = true;
        } else {
          received.set(seq, bytes);
        }
        return new Response(
          JSON.stringify({
            feedback_id: id,
            chunk_index: seq,
            chunk_sha256: chunkHash,
            ack: true,
            received_count: received.size,
            total_chunks: totalChunks,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/complete')) {
        const missing = Array.from({ length: totalChunks }, (_, i) => i).filter(
          (i) => !received.has(i),
        );
        if (missing.length) {
          return new Response(
            JSON.stringify({ error: 'missing_chunks', missing_chunks: missing }),
            { status: 409 },
          );
        }
        return new Response(
          JSON.stringify({
            status: 'completed',
            receipt: {
              receipt_id: 'FB-TEST-11111111',
              feedback_id: id,
              payload_sha256: payloadHash,
              raw_sha256: rawHash,
              chunks_received: totalChunks,
              accepted_at: '2026-12-26T12:00:05Z',
              receipt_mac: 'a'.repeat(64),
            },
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    };

    const queue = new FeedbackQueue(
      dbPath,
      { NISYRO_FEEDBACK_URL: 'http://127.0.0.1:8080/v1/feedback' },
      { send: fakeFetch, chunkSize: 1024 },
    );
    queue.enqueue(makePayload(id));
    await queue.flush();

    const item = queue.getItem(id)!;
    expect(totalChunks).toBeGreaterThan(1);
    expect(item.status).toBe('delivered');
    expect(item.receiptId).toBe('FB-TEST-11111111');
    expect(corruptOnce).toBe(true);
    expect(droppedOnce).toBe(true);
    queue.close();

    const db = new DatabaseSync(dbPath);
    const left = db.prepare('SELECT count(*) as n FROM feedback_chunks').get() as { n: number };
    expect(left.n).toBe(0);
    db.close();
  });

  it('refuses to mark delivered if receipt MAC or hash is invalid', async () => {
    const dbPath = tempDb();
    const id = '22222222-2222-4222-8222-222222222222';
    const fakeFetch: typeof fetch = async (input) => {
      if (String(input).endsWith('/init')) {
        return new Response(
          JSON.stringify({
            status: 'completed',
            receipt: {
              receipt_id: 'FB-BAD',
              feedback_id: id,
              payload_sha256: '0'.repeat(64),
              raw_sha256: '0'.repeat(64),
              chunks_received: 1,
              accepted_at: '2026-12-26T12:00:05Z',
              receipt_mac: 'invalid',
            },
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 500 });
    };
    const queue = new FeedbackQueue(
      dbPath,
      { NISYRO_FEEDBACK_URL: 'http://127.0.0.1:8080/v1/feedback' },
      { send: fakeFetch },
    );
    queue.enqueue(makePayload(id));
    await queue.flush();
    expect(queue.getItem(id)?.status).toBe('uploading');
    expect(queue.getItem(id)?.lastError).toBe('invalid_receipt');
    queue.close();
  });
});
