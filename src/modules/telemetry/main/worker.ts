import { parentPort, workerData } from 'node:worker_threads';
import { UploadQueue } from './queue';
import type { Change } from '../contract';
import type { TurnTelemetry, UsageEvent } from './events';

type Command =
  { event: UsageEvent } | { turn: TurnTelemetry } | { id: number; change?: Change } | 'close';

const { path, reset } = workerData as { path: string; reset: boolean };
const queue = new UploadQueue(path, process.env);
if (reset) queue.reset();
const port = parentPort!;
port.postMessage({ id: 0, status: queue.status() });
port.on('message', (input: Command) => {
  if (input === 'close') {
    queue.close();
    port.close();
    return;
  }
  if ('event' in input) {
    try {
      queue.track(input.event);
    } catch (error) {
      void error;
    }
    port.postMessage('recorded');
    return;
  }
  if ('turn' in input) {
    try {
      queue.trackTurn(input.turn);
    } catch (error) {
      void error;
    }
    port.postMessage('recorded');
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
