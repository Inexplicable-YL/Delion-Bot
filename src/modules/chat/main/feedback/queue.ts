import { DatabaseSync } from 'node:sqlite';
import { feedbackSchema } from '../../data/schema';
import {
  feedbackDestination,
  feedbackSchemaVersion,
  packFeedbackPayload,
  verifyFeedbackReceipt,
  type FeedbackReceipt,
  type FeedbackWirePayload,
} from './protocol';
import { completeFeedbackUpload, initFeedbackUpload, putFeedbackChunk } from './uploader';

const maxFailures = 12;
const maxChunkChecksumRetries = 3;

export type FeedbackItemStatus = 'queued' | 'uploading' | 'delivered' | 'failed';

export interface FeedbackQueueItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  sessionId: string;
  sessionTitle: string;
  description: string;
  turnCount: number;
  imageCount: number;
  rawSize: number;
  totalSize: number;
  totalChunks: number;
  ackedChunks: number;
  status: FeedbackItemStatus;
  lastError: string;
  receiptId: string;
  acceptedAt: string;
}

interface StoredRow {
  id: string;
  created_at: string;
  updated_at: string;
  session_id: string;
  session_title: string;
  description: string;
  contact: string;
  turn_count: number;
  image_count: number;
  raw_size: number;
  total_size: number;
  chunk_size: number;
  total_chunks: number;
  payload_sha256: string;
  raw_sha256: string;
  status: FeedbackItemStatus;
  acked_chunks: number;
  failures: number;
  next_attempt_at: number;
  last_error: string;
  receipt_id: string;
  receipt_mac: string;
  accepted_at: string;
}

interface StoredChunk {
  chunk_index: number;
  chunk_sha256: string;
  byte_len: number;
  data: Uint8Array;
  acked: number;
}

function readStoredRow(raw: Record<string, unknown>): StoredRow {
  return {
    id: String(raw.id),
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
    session_id: String(raw.session_id),
    session_title: String(raw.session_title),
    description: String(raw.description),
    contact: String(raw.contact),
    turn_count: Number(raw.turn_count),
    image_count: Number(raw.image_count),
    raw_size: Number(raw.raw_size),
    total_size: Number(raw.total_size),
    chunk_size: Number(raw.chunk_size),
    total_chunks: Number(raw.total_chunks),
    payload_sha256: String(raw.payload_sha256),
    raw_sha256: String(raw.raw_sha256),
    status: raw.status as FeedbackItemStatus,
    acked_chunks: Number(raw.acked_chunks),
    failures: Number(raw.failures),
    next_attempt_at: Number(raw.next_attempt_at),
    last_error: String(raw.last_error),
    receipt_id: String(raw.receipt_id),
    receipt_mac: String(raw.receipt_mac),
    accepted_at: String(raw.accepted_at),
  };
}

function readStoredChunk(raw: Record<string, unknown>): StoredChunk {
  return {
    chunk_index: Number(raw.chunk_index),
    chunk_sha256: String(raw.chunk_sha256),
    byte_len: Number(raw.byte_len),
    data: raw.data instanceof Uint8Array ? raw.data : new Uint8Array(),
    acked: Number(raw.acked),
  };
}

function toSummary(row: StoredRow): FeedbackQueueItem {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sessionId: row.session_id,
    sessionTitle: row.session_title,
    description: row.description,
    turnCount: row.turn_count,
    imageCount: row.image_count,
    rawSize: row.raw_size,
    totalSize: row.total_size,
    totalChunks: row.total_chunks,
    ackedChunks: row.acked_chunks,
    status: row.status,
    lastError: row.last_error,
    receiptId: row.receipt_id,
    acceptedAt: row.accepted_at,
  };
}

export class FeedbackQueue {
  private readonly db: DatabaseSync;
  private readonly env: NodeJS.ProcessEnv;
  private readonly send: typeof fetch;
  private readonly onUpdate?: (item: FeedbackQueueItem) => void;
  private readonly now: () => number;
  private readonly chunkSize?: number;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private controller?: AbortController;
  private closed = false;

  constructor(
    dbPath: string,
    env: NodeJS.ProcessEnv = process.env,
    options: {
      send?: typeof fetch;
      onUpdate?: (item: FeedbackQueueItem) => void;
      now?: () => number;
      chunkSize?: number;
    } = {},
  ) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(feedbackSchema);
    this.env = env;
    this.send = options.send ?? fetch;
    this.onUpdate = options.onUpdate;
    this.now = options.now ?? Date.now;
    this.chunkSize = options.chunkSize;
    this.schedule(250);
  }

  enqueue(payload: FeedbackWirePayload): FeedbackQueueItem {
    const packed = packFeedbackPayload(payload, this.chunkSize);
    const nowIso = new Date(this.now()).toISOString();
    const insertItem = this.db.prepare(`
      INSERT INTO feedback_items
        (id, created_at, updated_at, session_id, session_title, description, contact, turn_count, image_count,
         raw_size, total_size, chunk_size, total_chunks, payload_sha256, raw_sha256, status, acked_chunks, failures, next_attempt_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 0, 0)
    `);
    const insertChunk = this.db.prepare(`
      INSERT INTO feedback_chunks (feedback_id, chunk_index, chunk_sha256, byte_len, data, acked)
      VALUES (?, ?, ?, ?, ?, 0)
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      insertItem.run(
        payload.feedback_id,
        payload.created_at || nowIso,
        nowIso,
        payload.session.id,
        payload.session.title,
        payload.description,
        payload.contact,
        payload.turns.length,
        payload.screenshots.length,
        packed.rawSize,
        packed.totalSize,
        packed.chunkSize,
        packed.totalChunks,
        packed.payloadSha256,
        packed.rawSha256,
      );
      for (const chunk of packed.chunks) {
        insertChunk.run(
          payload.feedback_id,
          chunk.index,
          chunk.sha256,
          chunk.bytes.length,
          chunk.bytes,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const item = this.getItem(payload.feedback_id)!;
    this.onUpdate?.(item);
    this.schedule(0);
    return item;
  }

  list(): FeedbackQueueItem[] {
    const rows = this.db
      .prepare('SELECT * FROM feedback_items ORDER BY created_at DESC LIMIT 100')
      .all();
    return rows.map((raw) => toSummary(readStoredRow(raw)));
  }

  getItem(id: string): FeedbackQueueItem | undefined {
    const row = this.getRow(id);
    return row ? toSummary(row) : undefined;
  }

  private getRow(id: string): StoredRow | undefined {
    return this.db.prepare('SELECT * FROM feedback_items WHERE id=?').get(id) as
      StoredRow | undefined;
  }

  retry(id: string): FeedbackQueueItem {
    const existing = this.getRow(id);
    if (!existing) throw new Error('feedback_not_found');
    if (existing.status === 'delivered') return toSummary(existing);
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(
        `UPDATE feedback_items SET status='queued', failures=0, next_attempt_at=0, last_error='', updated_at=? WHERE id=?`,
      )
      .run(nowIso, id);
    const updated = this.getItem(id)!;
    this.onUpdate?.(updated);
    this.schedule(0);
    return updated;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM feedback_items WHERE id=?').run(id);
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delayMs);
    this.timer.unref?.();
  }

  flush(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.running) {
      this.running = this.pump().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private markDelivered(row: StoredRow, receipt: FeedbackReceipt): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `UPDATE feedback_items
           SET status='delivered', acked_chunks=total_chunks, last_error='', receipt_id=?, receipt_mac=?, accepted_at=?, updated_at=?
           WHERE id=?`,
        )
        .run(receipt.receipt_id, receipt.receipt_mac, receipt.accepted_at, nowIso, row.id);
      this.db.prepare('DELETE FROM feedback_chunks WHERE feedback_id=?').run(row.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const item = this.getItem(row.id);
    if (item) this.onUpdate?.(item);
  }

  private markFailed(id: string, error: string): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(`UPDATE feedback_items SET status='failed', last_error=?, updated_at=? WHERE id=?`)
      .run(error, nowIso, id);
    const item = this.getItem(id);
    if (item) this.onUpdate?.(item);
  }

  private markRetry(row: StoredRow, error: string, retryAfterMs?: number): void {
    const failures = row.failures + 1;
    if (failures >= maxFailures) {
      this.markFailed(row.id, error);
      return;
    }
    const backoff = retryAfterMs ?? Math.min(300_000, 2_000 * 2 ** Math.min(failures - 1, 7));
    const nextAt = this.now() + backoff;
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(
        `UPDATE feedback_items SET status='uploading', failures=?, next_attempt_at=?, last_error=?, updated_at=? WHERE id=?`,
      )
      .run(failures, nextAt, error, nowIso, row.id);
    const item = this.getItem(row.id);
    if (item) this.onUpdate?.(item);
  }

  private syncChunkAckState(id: string, receivedSet: ReadonlySet<number>): void {
    const nowIso = new Date(this.now()).toISOString();
    const chunks = this.db
      .prepare('SELECT chunk_index FROM feedback_chunks WHERE feedback_id=?')
      .all(id) as { chunk_index: number }[];
    const setAck = this.db.prepare(
      'UPDATE feedback_chunks SET acked=? WHERE feedback_id=? AND chunk_index=?',
    );
    let acked = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const c of chunks) {
        const flag = receivedSet.has(c.chunk_index) ? 1 : 0;
        setAck.run(flag, id, c.chunk_index);
        if (flag) acked++;
      }
      this.db
        .prepare('UPDATE feedback_items SET status=?, acked_chunks=?, updated_at=? WHERE id=?')
        .run('uploading', acked, nowIso, id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const item = this.getItem(id);
    if (item) this.onUpdate?.(item);
  }

  private markChunksUnacked(id: string, indices: readonly number[]): void {
    const nowIso = new Date(this.now()).toISOString();
    const stmt = this.db.prepare(
      'UPDATE feedback_chunks SET acked=0 WHERE feedback_id=? AND chunk_index=?',
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const idx of indices) stmt.run(id, idx);
      const countRow = this.db
        .prepare('SELECT count(*) as n FROM feedback_chunks WHERE feedback_id=? AND acked=1')
        .get(id) as { n: number };
      this.db
        .prepare('UPDATE feedback_items SET acked_chunks=?, updated_at=? WHERE id=?')
        .run(countRow.n, nowIso, id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private async deliverOne(row: StoredRow, baseUrl: string): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const expected = {
        id: row.id,
        payloadSha256: row.payload_sha256,
        rawSha256: row.raw_sha256,
        totalChunks: row.total_chunks,
      };
      const init = await initFeedbackUpload(
        baseUrl,
        {
          schema_version: feedbackSchemaVersion,
          feedback_id: row.id,
          total_size: row.total_size,
          raw_size: row.raw_size,
          chunk_size: row.chunk_size,
          total_chunks: row.total_chunks,
          payload_sha256: row.payload_sha256,
          raw_sha256: row.raw_sha256,
          encoding: 'gzip+json',
        },
        controller,
        this.send,
      );
      if (init.kind === 'completed') {
        if (verifyFeedbackReceipt(expected, init.receipt)) {
          this.markDelivered(row, init.receipt);
        } else {
          this.markRetry(row, 'invalid_receipt');
        }
        return;
      }
      if (init.kind === 'conflict') {
        this.markFailed(row.id, 'server_conflict');
        return;
      }
      if (init.kind === 'drop') {
        this.markFailed(row.id, init.error);
        return;
      }
      if (init.kind === 'retry') {
        this.markRetry(row, init.error, init.retryAfterMs);
        return;
      }

      this.syncChunkAckState(row.id, new Set(init.receivedChunks));

      for (let round = 0; round < 3; round++) {
        const pendingChunks = this.db
          .prepare(
            'SELECT chunk_index, chunk_sha256, byte_len, data, acked FROM feedback_chunks WHERE feedback_id=? AND acked=0 ORDER BY chunk_index',
          )
          .all(row.id)
          .map(readStoredChunk);

        for (const chunk of pendingChunks) {
          if (this.closed) return;
          const bytes = Buffer.from(chunk.data);
          let attempts = 0;
          while (true) {
            const res = await putFeedbackChunk(
              baseUrl,
              row.id,
              chunk.chunk_index,
              row.payload_sha256,
              chunk.chunk_sha256,
              bytes,
              controller,
              this.send,
            );
            if (res.kind === 'ack') {
              if (res.receipt && verifyFeedbackReceipt(expected, res.receipt)) {
                this.markDelivered(row, res.receipt);
                return;
              }
              const nowIso = new Date(this.now()).toISOString();
              this.db
                .prepare('UPDATE feedback_chunks SET acked=1 WHERE feedback_id=? AND chunk_index=?')
                .run(row.id, chunk.chunk_index);
              const countRow = this.db
                .prepare(
                  'SELECT count(*) as n FROM feedback_chunks WHERE feedback_id=? AND acked=1',
                )
                .get(row.id) as { n: number };
              this.db
                .prepare('UPDATE feedback_items SET acked_chunks=?, updated_at=? WHERE id=?')
                .run(countRow.n, nowIso, row.id);
              const item = this.getItem(row.id);
              if (item) this.onUpdate?.(item);
              break;
            }
            if (res.kind === 'checksum' && attempts < maxChunkChecksumRetries) {
              attempts++;
              continue;
            }
            if (res.kind === 'not_found') {
              this.markRetry(row, 'upload_expired');
              return;
            }
            if (res.kind === 'drop') {
              this.markFailed(row.id, res.error);
              return;
            }
            this.markRetry(row, res.error, res.kind === 'retry' ? res.retryAfterMs : undefined);
            return;
          }
        }

        const done = await completeFeedbackUpload(
          baseUrl,
          {
            feedback_id: row.id,
            payload_sha256: row.payload_sha256,
            raw_sha256: row.raw_sha256,
            total_chunks: row.total_chunks,
          },
          controller,
          this.send,
        );
        if (done.kind === 'completed') {
          if (verifyFeedbackReceipt(expected, done.receipt)) {
            this.markDelivered(row, done.receipt);
          } else {
            this.markRetry(row, 'invalid_receipt');
          }
          return;
        }
        if (done.kind === 'missing') {
          this.markChunksUnacked(row.id, done.missingChunks);
          continue;
        }
        if (done.kind === 'not_found') {
          this.markRetry(row, 'upload_expired');
          return;
        }
        if (done.kind === 'drop') {
          this.markFailed(row.id, done.error);
          return;
        }
        this.markRetry(row, done.error, done.retryAfterMs);
        return;
      }
      this.markRetry(row, 'missing_chunks_exhausted');
    } catch (error) {
      if (!this.closed) {
        const message = error instanceof Error ? error.message : 'network_error';
        this.markRetry(row, message);
      }
    } finally {
      if (this.controller === controller) this.controller = undefined;
    }
  }

  private async pump(): Promise<void> {
    if (this.closed) return;
    const baseUrl = feedbackDestination(this.env);
    while (!this.closed) {
      const next = this.db
        .prepare(
          `SELECT * FROM feedback_items WHERE status IN ('queued', 'uploading') AND next_attempt_at <= ? ORDER BY created_at ASC LIMIT 1`,
        )
        .get(this.now()) as StoredRow | undefined;
      if (!next) break;
      if (!baseUrl) {
        this.markFailed(next.id, 'endpoint_not_configured');
        continue;
      }
      await this.deliverOne(next, baseUrl);
    }
    if (this.closed) return;
    const soonest = this.db
      .prepare(
        `SELECT min(next_attempt_at) as due FROM feedback_items WHERE status IN ('queued', 'uploading')`,
      )
      .get() as { due: number | null };
    if (soonest.due !== null) {
      this.schedule(Math.max(100, soonest.due - this.now()));
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.controller?.abort();
    try {
      this.db.close();
    } catch (error) {
      void error;
    }
  }
}
