import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';

interface AssistantSource extends AsyncIterable<AssistantMessageEvent> {
  result(): Promise<AssistantMessage>;
}

export function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(cause);
      },
    );
  });
}

function release(iterator: AsyncIterator<AssistantMessageEvent>) {
  void Promise.resolve()
    .then(() => iterator.return?.())
    .catch(() => undefined);
}

export class ProviderSource {
  private readonly controller = new AbortController();
  private iterator?: AsyncIterator<AssistantMessageEvent>;
  private source?: AssistantSource;
  private phase: 'ready' | 'connecting' | 'reading' | 'result' | 'closed' = 'ready';
  readonly signal: AbortSignal;
  constructor(parent: AbortSignal) {
    this.signal = AbortSignal.any([parent, this.controller.signal]);
  }
  async open(connect: () => AssistantSource | Promise<AssistantSource>) {
    this.signal.throwIfAborted();
    if (this.phase !== 'ready') throw new Error('Provider stream already opened');
    this.phase = 'connecting';
    const connection = Promise.resolve(connect()).then((source) => {
      const iterator = source[Symbol.asyncIterator]();
      if (this.signal.aborted || this.phase !== 'connecting') {
        release(iterator);
        this.signal.throwIfAborted();
        throw new Error('Provider stream closed while connecting');
      }
      this.iterator = iterator;
      this.source = source;
      this.phase = 'reading';
    });
    await waitFor(connection, this.signal);
  }
  async next() {
    this.signal.throwIfAborted();
    if (this.phase !== 'reading' || !this.iterator) throw new Error('Provider stream not readable');
    const entry = await waitFor(this.iterator.next(), this.signal);
    this.signal.throwIfAborted();
    if (entry.done) this.phase = 'result';
    return entry;
  }
  result() {
    this.signal.throwIfAborted();
    if (this.phase !== 'result' || !this.source) throw new Error('Provider stream has not ended');
    return waitFor(this.source.result(), this.signal);
  }
  close() {
    if (this.phase === 'closed') return;
    const iterator = this.iterator;
    this.phase = 'closed';
    this.iterator = undefined;
    this.source = undefined;
    this.controller.abort();
    if (iterator) release(iterator);
  }
}
