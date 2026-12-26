import { isDeepStrictEqual } from 'node:util';
import type { ToolCall } from '../admission';
import { validateToolArguments } from '../value';
export interface ResultIdentity {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: Record<string, unknown>;
}
interface Owner {
  request: ToolCall;
  identity: object;
  epoch: number;
  phase: 'checking' | 'approved' | 'blocked' | 'executed' | 'delivering';
  lifetime: AbortController;
  source: AbortSignal;
}
export type Rejection =
  'unknown' | 'obsolete' | 'duplicate' | 'unapproved' | 'changed' | 'ambiguous' | 'revoked';
export interface AdmissionReceipt {
  current: () => boolean;
  complete: (blocked: boolean) => void;
  abandon: () => void;
}
interface DeliveryReceipt {
  ok: true;
  current: () => boolean;
  signal: AbortSignal;
  release: () => void;
  blocked: boolean;
}
function sameOperation(request: ToolCall, result: ResultIdentity) {
  return (
    request.toolName === result.toolName &&
    request.toolCallId === result.toolCallId &&
    request.parentToolCallId === result.parentToolCallId
  );
}
function sameInput(request: ToolCall, result: ResultIdentity) {
  return (
    request.input === result.input ||
    (validateToolArguments(result.input).valid && isDeepStrictEqual(request.input, result.input))
  );
}
export class ResultOwnership {
  private readonly active = new Map<string, Owner>();
  private readonly identities = new WeakMap<object, Owner>();
  private readonly historical = new Set<string>();
  private readonly repeated = new Set<string>();
  private epoch = 0;
  private saturated = false;
  private live(owner: Owner) {
    return (
      owner.epoch === this.epoch &&
      this.active.get(owner.request.toolCallId) === owner &&
      !owner.lifetime.signal.aborted
    );
  }
  private retire(owner: Owner) {
    if (!this.live(owner)) return;
    const id = owner.request.toolCallId;
    this.active.delete(id);
    if (this.historical.size >= 32768) this.saturated = true;
    else this.historical.add(id);
    owner.lifetime.abort();
  }
  begin(request: ToolCall, source: AbortSignal): AdmissionReceipt | undefined {
    const id = request.toolCallId;
    if (
      !id ||
      id.length > 2048 ||
      this.active.has(id) ||
      this.active.size >= 4096 ||
      source.aborted ||
      !validateToolArguments(request.input).valid
    )
      return;
    const previous = this.identities.get(request.input);
    if (previous && this.live(previous) && previous.request.toolCallId === id) return;
    if (this.historical.has(id)) this.repeated.add(id);
    const owner: Owner = {
      request: { ...request },
      epoch: this.epoch,
      phase: 'checking',
      identity: request.input,
      lifetime: new AbortController(),
      source,
    };
    this.active.set(id, owner);
    this.identities.set(request.input, owner);
    const current = () => this.live(owner) && !source.aborted;
    return {
      current,
      complete: (blocked) => {
        if (!this.live(owner) || owner.phase !== 'checking') return;
        if (!validateToolArguments(request.input).valid) {
          this.retire(owner);
          return;
        }
        owner.request.input = structuredClone(request.input);
        owner.phase = blocked ? 'blocked' : 'approved';
      },
      abandon: () => this.retire(owner),
    };
  }
  executed(id: string, input: unknown) {
    const owner = this.active.get(id);
    if (
      !owner ||
      (owner.phase !== 'approved' && owner.phase !== 'executed') ||
      !this.live(owner) ||
      owner.source.aborted
    )
      return;
    if (!validateToolArguments(input).valid) return;
    if (input !== owner.identity) {
      if (!isDeepStrictEqual(input, owner.request.input)) return;
      this.identities.set(input as object, owner);
    }
    owner.request.input = structuredClone(input as Record<string, unknown>);
    owner.phase = 'executed';
  }
  receive(
    result: ResultIdentity,
    isError: boolean,
  ): DeliveryReceipt | { ok: false; reason: Rejection } {
    const owner = this.active.get(result.toolCallId);
    const previous = this.identities.get(result.input);
    if (previous && previous !== owner && previous.request.toolCallId === result.toolCallId)
      return { ok: false, reason: 'obsolete' };
    if (!owner)
      return {
        ok: false,
        reason: this.historical.has(result.toolCallId) ? 'duplicate' : 'unknown',
      };
    if (owner.phase === 'delivering') return { ok: false, reason: 'duplicate' };
    if (owner.phase === 'checking' || (owner.phase === 'blocked' && !isError))
      return { ok: false, reason: 'unapproved' };
    if (!sameOperation(owner.request, result)) return { ok: false, reason: 'changed' };
    if (!this.live(owner) || owner.source.aborted) {
      this.retire(owner);
      return { ok: false, reason: 'revoked' };
    }
    if (previous !== owner && owner.identity !== result.input) {
      if (this.repeated.has(result.toolCallId) || this.saturated)
        return { ok: false, reason: 'ambiguous' };
    }
    if (!sameInput(owner.request, result)) return { ok: false, reason: 'changed' };
    const blocked = owner.phase === 'blocked';
    owner.phase = 'delivering';
    const signal = AbortSignal.any([owner.source, owner.lifetime.signal]);
    return {
      ok: true,
      current: () => !signal.aborted && this.live(owner),
      signal,
      blocked,
      release: () => this.retire(owner),
    };
  }
  reset() {
    this.epoch++;
    const old = Array.from(this.active.values());
    this.active.clear();
    this.repeated.clear();
    for (const owner of old) {
      if (this.historical.size >= 32768) this.saturated = true;
      else this.historical.add(owner.request.toolCallId);
      owner.lifetime.abort();
    }
  }
}
