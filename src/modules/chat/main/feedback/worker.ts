import { rmSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { FeedbackWirePayload } from './protocol';
import { FeedbackQueue } from './queue';

type Command =
  | { id: number; op: 'enqueue'; payload: FeedbackWirePayload }
  | { id: number; op: 'list' }
  | { id: number; op: 'retry'; feedbackId: string }
  | { id: number; op: 'remove'; feedbackId: string }
  | 'close';

process.on('uncaughtException', (error) => {
  void error;
});
process.on('unhandledRejection', (error) => {
  void error;
});

function cleanupSqliteFiles(dbPath: string): void {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      rmSync(file, { force: true });
    } catch (error) {
      void error;
    }
  }
}

const { path } = workerData as { path: string };
const port = parentPort!;

function openQueue(dbPath: string): FeedbackQueue | undefined {
  const onUpdate = (item: unknown) => {
    try {
      port.postMessage({ event: 'updated', item });
    } catch (error) {
      void error;
    }
  };
  try {
    return new FeedbackQueue(dbPath, process.env, { onUpdate });
  } catch (error) {
    void error;
    cleanupSqliteFiles(dbPath);
    try {
      return new FeedbackQueue(dbPath, process.env, { onUpdate });
    } catch (retryError) {
      void retryError;
      return undefined;
    }
  }
}

const queue = openQueue(path);

port.on('message', (input: Command) => {
  if (input === 'close') {
    try {
      queue?.close();
    } catch (error) {
      void error;
    }
    port.close();
    return;
  }
  if (!queue) {
    port.postMessage({ id: input.id, error: 'feedback_queue_unavailable' });
    return;
  }
  try {
    if (input.op === 'enqueue') {
      port.postMessage({ id: input.id, result: queue.enqueue(input.payload) });
    } else if (input.op === 'list') {
      port.postMessage({ id: input.id, result: queue.list() });
    } else if (input.op === 'retry') {
      port.postMessage({ id: input.id, result: queue.retry(input.feedbackId) });
    } else if (input.op === 'remove') {
      queue.remove(input.feedbackId);
      port.postMessage({ id: input.id, result: undefined });
    }
  } catch (error) {
    port.postMessage({
      id: input.id,
      error: error instanceof Error ? error.message : 'feedback_worker_error',
    });
  }
});
