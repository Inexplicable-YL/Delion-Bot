import { TurnLeases, type LeaseKind } from '../leases/scope';
export class HookWindow {
  private leases?: TurnLeases;
  constructor(
    private readonly owner: () => { session: string; turn?: string } = () => ({ session: '' }),
  ) {}
  open(...signals: (AbortSignal | undefined)[]) {
    return this.acquire('hook', signals);
  }
  review(...signals: (AbortSignal | undefined)[]) {
    return this.acquire('approval', signals);
  }
  private acquire(kind: LeaseKind, signals: (AbortSignal | undefined)[]) {
    const available = signals.filter((signal): signal is AbortSignal => signal !== undefined);
    const source = available.length === 1 ? available[0] : AbortSignal.any(available);
    const leases = (this.leases ??= new TurnLeases(this.owner()));
    const lease = leases.acquire(kind, source);
    if (!lease)
      return {
        signal: source?.aborted ? source : AbortSignal.abort(new Error('Hook capacity exceeded')),
        live: () => false,
        close: () => false,
      };
    return { signal: lease.signal, live: lease.current, close: () => lease.close() };
  }
  reset() {
    const previous = this.leases;
    this.leases = undefined;
    previous?.close();
  }
}
