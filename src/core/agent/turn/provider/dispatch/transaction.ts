import type { ReferenceReceipt } from '../media/reference-receipt';
import { OutputCommitment } from '../media/commitment';
import type { Api, Model, ProviderResponse } from '@earendil-works/pi-ai';
import type { Agent } from '@earendil-works/pi-agent-core';
import type { RequestPayload, TransferEvidence } from '../payload';
import { prepareTranscript } from '../transcript/transaction';
import { DispatchOwnership } from './ownership';
import { ResponseHistory } from './response';
type Route = Model<Api>;
type Options = NonNullable<Parameters<Agent['streamFunction']>[2]>;
interface DispatchOptions {
  model: Route;
  signal: AbortSignal;
  callbacks?: Pick<Options, 'onPayload' | 'onResponse' | 'onProviderStreamEvent'>;
  files?: RequestPayload;
  capture?: (value: unknown) => void;
  response: (value: ProviderResponse) => void;
  observe?: (value: unknown) => void;
}
export class ProviderDispatch {
  readonly commitment: OutputCommitment;
  private reference?: ReferenceReceipt;
  get receipt() {
    return this.reference;
  }
  private ownership: DispatchOwnership;
  private responses = new ResponseHistory();
  private published = 0;
  private replaced = 0;
  private repaired = 0;
  private patched = 0;
  private events = 0;
  private hookMs = 0;
  private transformMs = 0;
  private uploadMs = 0;
  private transfer?: TransferEvidence;
  private started = performance.now();
  private firstPayload?: number;
  private firstResponse?: number;
  private firstEvent?: number;
  constructor(private readonly input: DispatchOptions) {
    this.commitment = new OutputCommitment(input.model.api);
    this.ownership = new DispatchOwnership(input.model, input.signal);
  }
  get retryBlocked() {
    return this.responses.retryBlocked;
  }
  private async prepare(payload: unknown, model: Route, signal: AbortSignal) {
    const hook = this.input.callbacks?.onPayload;
    if (!hook) return;
    const start = performance.now();
    try {
      const result = await this.ownership.invoke(
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return hook(payload, model);
        }),
        signal,
      );
      if (result != null) this.replaced++;
      return result;
    } finally {
      this.hookMs += performance.now() - start;
    }
  }
  private patch(payload: unknown, model: Route) {
    const start = performance.now();
    try {
      const repaired = prepareTranscript(model.api, payload);
      if (repaired) this.repaired++;
      return repaired;
    } finally {
      this.transformMs += performance.now() - start;
    }
  }
  private async upload(payload: unknown, model: Route, signal: AbortSignal) {
    if (!this.input.files) return;
    const start = performance.now();
    try {
      const patched = await this.input.files.patch(
        model,
        payload,
        signal,
        (report) => {
          this.transfer = report;
        },
        (receipt) => {
          this.reference = receipt;
        },
      );
      if (patched) this.patched++;
      return patched;
    } finally {
      this.uploadMs += performance.now() - start;
    }
  }
  readonly onPayload = async (payload: unknown, model: Route) => {
    if (this.ownership.closed) return;
    const owner = this.ownership.reserve(model);
    this.reference = undefined;
    this.transfer = undefined;
    this.firstPayload ??= performance.now();
    try {
      const replaced = await this.prepare(payload, model, owner.signal);
      owner.current();
      const transformed = this.patch(replaced ?? payload, model);
      owner.current();
      const patched = await this.upload(transformed ?? replaced ?? payload, model, owner.signal);
      owner.current();
      const replacement = patched ?? transformed ?? replaced;
      this.input.capture?.(replacement ?? payload);
      owner.commit();
      this.published++;
      return replacement;
    } finally {
      owner.release();
    }
  };
  readonly onResponse = (value: ProviderResponse, model: Route) => {
    if (!this.ownership.response(model)) return;
    this.firstResponse ??= performance.now();
    const snapshot = this.responses.record(value);
    if (snapshot) this.input.response(snapshot);
    const callback = this.input.callbacks?.onResponse;
    if (callback) return this.ownership.invoke(Promise.resolve(callback(value, model)));
  };
  readonly onProviderStreamEvent = (value: unknown, model: Route) => {
    if (!this.ownership.stream(model)) return;
    this.firstEvent ??= performance.now();
    this.events++;
    this.commitment.wire(value);
    this.input.observe?.(value);
    const callback = this.input.callbacks?.onProviderStreamEvent;
    if (callback) return this.ownership.invoke(Promise.resolve(callback(value, model)));
  };
  delivered() {
    this.ownership.stream();
  }
  close() {
    this.ownership.close();
  }
  snapshot() {
    const elapsed = (at: number | undefined) =>
      at === undefined ? undefined : Math.round(at - this.started);
    return {
      ownership: this.ownership.snapshot(),
      commitment: this.commitment.snapshot(),
      responses: this.responses.snapshot(),
      payload: {
        published: this.published,
        replaced: this.replaced,
        repaired: this.repaired,
        patched: this.patched,
      },
      transfer: this.transfer,
      events: this.events,
      timing: {
        firstPayloadMs: elapsed(this.firstPayload),
        firstResponseMs: elapsed(this.firstResponse),
        firstEventMs: elapsed(this.firstEvent),
        hookMs: Math.round(this.hookMs),
        transformMs: Math.round(this.transformMs),
        uploadMs: Math.round(this.uploadMs),
      },
    };
  }
}
export type DispatchEvidence = ReturnType<ProviderDispatch['snapshot']>;
