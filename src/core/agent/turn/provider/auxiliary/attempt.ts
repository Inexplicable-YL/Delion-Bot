import type { Api, AssistantMessage, Model, ProviderResponse } from '@earendil-works/pi-ai';
import type { StreamFn } from '../request';
import { ProviderDispatch } from '../dispatch/transaction';
import { snapshotResponse } from '../dispatch/response';
import { ProviderSource } from '../source';
import { errorResponse } from '../llm-stream-timeout';
import type { AuxiliaryDeadline } from './deadline';
interface Input {
  model: Model<Api>;
  context: Parameters<StreamFn>[1];
  options: Parameters<StreamFn>[2];
  timed: StreamFn;
  budget: AuxiliaryDeadline;
}
type Event = import('@earendil-works/pi-ai').AssistantMessageEvent;
function freezeRetry(response: ProviderResponse | undefined): ProviderResponse {
  return {
    status: response?.status ?? 0,
    headers: { ...response?.headers, 'x-should-retry': 'false' },
  };
}
function guardedResponse(value: ProviderResponse | undefined, dispatch: ProviderDispatch) {
  const snapshot = dispatch.snapshot();
  const barrier = snapshot.responses.barrier;
  const blocked =
    barrier === 'account' ||
    barrier === 'provider' ||
    barrier === 'unverified' ||
    snapshot.ownership.failed > 0 ||
    snapshot.ownership.rejected > 0;
  if (blocked) return freezeRetry(value);
  if (!value) return;
  if (!value.status) return value;
  return snapshotResponse(value) ?? freezeRetry(undefined);
}
export class AuxiliaryAttempt {
  private readonly source: ProviderSource;
  private readonly dispatch: ProviderDispatch;
  private response?: ProviderResponse;
  private opened = false;
  private ended = false;
  private frames = 0;
  private received = 0;
  private first?: number;
  private started = performance.now();
  private partial?: AssistantMessage;
  constructor(private readonly input: Input) {
    this.source = new ProviderSource(input.budget.signal);
    this.dispatch = new ProviderDispatch({
      model: input.model,
      signal: this.source.signal,
      callbacks: input.options,
      response: (received) => {
        this.response = received;
      },
    });
  }
  private connect() {
    const { model, options, context, timed, budget } = this.input;
    return this.source.open(() =>
      timed(model, context, {
        ...options,
        signal: this.source.signal,
        timeoutMs: budget.admit(),
        maxRetries: 0,
        onPayload: this.dispatch.onPayload,
        onResponse: this.dispatch.onResponse,
        onProviderStreamEvent: this.dispatch.onProviderStreamEvent,
      }),
    );
  }
  private observe(event: Event) {
    this.first ??= performance.now();
    this.frames++;
    this.dispatch.commitment.accept(event);
    if ('partial' in event) this.partial = event.partial;
    if ('delta' in event && typeof event.delta === 'string')
      this.received += Buffer.byteLength(event.delta);
  }
  private complete(message: AssistantMessage) {
    this.ended = true;
    const response = guardedResponse(errorResponse(message) ?? this.response, this.dispatch);
    const committed = this.dispatch.commitment.committed || !!message.content.length;
    const now = performance.now();
    return {
      message,
      response,
      committed,
      evidence: {
        frames: this.frames,
        bytes: this.received,
        elapsedMs: Math.round(now - this.started),
        firstEventMs: this.first === undefined ? undefined : Math.round(this.first - this.started),
        committed,
        dispatch: this.dispatch.snapshot(),
      },
    };
  }
  async run(emit: (event: Event) => void) {
    if (this.opened) throw Error('Duplicate auxiliary dispatch');
    this.opened = true;
    try {
      await this.connect();
      for (;;) {
        const next = await this.source.next();
        if (next.done) return this.complete(await this.source.result());
        const event = next.value;
        this.observe(event);
        if (event.type === 'error') return this.complete(event.error);
        if (event.type === 'done') return this.complete(event.message);
        emit(event);
      }
    } finally {
      this.dispatch.close();
      this.source.close();
    }
  }
  interrupted() {
    if (!this.ended) return this.partial;
  }
}
