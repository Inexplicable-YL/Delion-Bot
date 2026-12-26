import type { Api, AssistantMessage, Model, ProviderResponse } from '@earendil-works/pi-ai';
import type { MediaRemoval, MediaRecovery } from '../rejected-media-retry';
import type { ReferenceReceipt } from './reference-receipt';
import { referenceRejection } from './reference-policy';
import { retryBarrier, snapshotResponse } from '../dispatch/response';
import type { OutputCommitment } from './commitment';
import { channel } from 'node:diagnostics_channel';
export type MediaAction = MediaRemoval | 'reduce' | 'omit' | 'inline';
const decisions = channel('nisyro.agent.request.media_decision');
interface Input {
  signal: AbortSignal;
  dispatched: boolean;
  blocked: boolean;
  commitment: OutputCommitment;
  count: number;
  message: AssistantMessage;
  response?: ProviderResponse;
  recovery?: MediaRecovery;
  receipt?: ReferenceReceipt;
  fallback: (message: string) => 'reduce' | 'omit' | undefined;
}
type Refusal =
  | 'cancelled'
  | 'not_sent'
  | 'provider'
  | 'no_media'
  | 'committed'
  | 'terminal'
  | 'exhausted'
  | 'unchanged'
  | 'unrecognized'
  | 'repeat_reference'
  | 'route_changed';
function identity(model: Model<Api>) {
  return JSON.stringify([model.api, model.provider, model.id, model.baseUrl]);
}
export class MediaReplay {
  private route: string;
  private ordinal = 0;
  private inline = false;
  private reduced = false;
  private removed = false;
  private lastCount?: number;
  private previous?: MediaAction;
  private lastDecision?: MediaAction | Refusal;
  private exhausted = false;
  constructor(private model: Model<Api>) {
    this.route = identity(model);
  }
  get forceInline() {
    return this.inline;
  }
  get strategy() {
    return this.previous;
  }
  private stop(reason: Refusal) {
    this.lastDecision = reason;
    return undefined;
  }
  private choose(input: Input): MediaAction | undefined {
    const { message, response, signal, commitment, dispatched, count, receipt, blocked } = input;
    if (signal.aborted) return this.stop('cancelled');
    if (!dispatched) return this.stop('not_sent');
    if (identity(this.model) !== this.route) return this.stop('route_changed');
    if (message.stopReason !== 'error') return this.stop('terminal');
    if (commitment.committed || message.content.length) return this.stop('committed');
    if (blocked) return this.stop('provider');
    if (response) {
      const snapshot = snapshotResponse(response);
      if (snapshot && retryBarrier(snapshot)) return this.stop('provider');
      if (!snapshot && response.status !== 0) return this.stop('provider');
      if (!snapshot && response.headers?.['x-should-retry']?.trim().toLowerCase() === 'false')
        return this.stop('provider');
    }
    if (this.exhausted || this.ordinal >= 5) return this.stop('exhausted');
    const reason = referenceRejection(message.errorMessage, response);
    if (reason) {
      if (!receipt || this.inline || !receipt.reject(reason)) return this.stop('repeat_reference');
      this.inline = true;
      return 'inline';
    }
    if (!count) return this.stop('no_media');
    if (this.removed && this.lastCount !== undefined && count >= this.lastCount)
      return this.stop('unchanged');
    const specific = input.recovery?.retry(message.errorMessage);
    if (specific) {
      this.removed = true;
      return specific;
    }
    if (this.reduced || this.removed) return this.stop('exhausted');
    const fallback = input.fallback(message.errorMessage ?? '');
    if (!fallback) return this.stop('unrecognized');
    this.reduced = true;
    return fallback;
  }
  decide(input: Input) {
    const next = this.choose(input);
    if (next) {
      this.ordinal++;
      this.lastCount = input.count;
      this.lastDecision = next;
      this.previous = next;
    } else this.exhausted = true;
    if (decisions.hasSubscribers)
      decisions.publish({
        ...this.snapshot(),
        images: input.count,
        commitment: input.commitment.snapshot(),
        retry: !!next,
      });
    return next;
  }
  snapshot() {
    return {
      ordinal: this.ordinal,
      inline: this.inline,
      reduced: this.reduced,
      removed: this.removed,
      last: this.lastDecision,
    };
  }
}
