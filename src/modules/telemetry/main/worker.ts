import { rmSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { UploadQueue } from './queue';
import type { Change } from '../contract';
import type { TurnTelemetry, UsageEvent } from './events';

type Command =
  { event: UsageEvent } | { turn: TurnTelemetry } | { id: number; change?: Change } | 'close';

process.on('uncaughtException', (error) => {
  void error;
});
process.on('unhandledRejection', (error) => {
  void error;
});

function cleanupSqliteFiles(dbPath: string) {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      rmSync(file, { force: true });
    } catch (error) {
      void error;
    }
  }
}

function openQueue(dbPath: string, reset: boolean): UploadQueue | undefined {
  let instance: UploadQueue | undefined;
  try {
    instance = new UploadQueue(dbPath, process.env);
  } catch (error) {
    void error;
    cleanupSqliteFiles(dbPath);
    try {
      instance = new UploadQueue(dbPath, process.env);
    } catch (retryError) {
      void retryError;
      return undefined;
    }
  }
  if (reset) {
    try {
      instance.reset();
    } catch (error) {
      void error;
    }
  }
  return instance;
}

const { path, reset } = workerData as { path: string; reset: boolean };
const queue = openQueue(path, reset);
const port = parentPort!;
if (queue) {
  try {
    port.postMessage({ id: 0, status: queue.status() });
  } catch (error) {
    void error;
  }
}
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
  if ('event' in input) {
    try {
      queue?.track(input.event);
    } catch (error) {
      void error;
    }
    port.postMessage('recorded');
    return;
  }
  if ('turn' in input) {
    try {
      queue?.trackTurn(input.turn);
    } catch (error) {
      void error;
    }
    port.postMessage('recorded');
    return;
  }
  if (!queue) {
    port.postMessage({ id: input.id, error: true });
    return;
  }
  try {
    const status = input.change ? queue.change(input.change) : queue.status();
    port.postMessage({ id: input.id, status });
  } catch (error) {
    void error;
    port.postMessage({ id: input.id, error: true });
  }
});
