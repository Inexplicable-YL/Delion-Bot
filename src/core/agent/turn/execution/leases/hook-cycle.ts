import { TurnLeases } from './scope';
import type { HookEvent } from '../../../../protocol/hook-preferences';
interface Cycle {
  session: string;
  turn?: string;
  source: AbortSignal;
  generation: number;
  leases: TurnLeases;
  closing: boolean;
}
export class HookCycles {
  private generation = 0;
  private active?: Cycle;
  private replace(session: string, turn: string | undefined, source: AbortSignal) {
    const prior = this.active;
    const next: Cycle = {
      session,
      turn,
      source,
      generation: ++this.generation,
      leases: new TurnLeases(
        { session, turn, signal: source },
        { active: 2048, perKind: { approval: 512 } },
      ),
      closing: false,
    };
    this.active = next;
    if (prior) {
      prior.closing = true;
      prior.leases.close('superseded');
    }
    return next;
  }
  open(
    session: string,
    turn: string | undefined,
    source: AbortSignal,
    event: HookEvent,
    signal?: AbortSignal,
  ) {
    const prior = this.active;
    const cycle =
      prior &&
      !prior.closing &&
      prior.session === session &&
      prior.turn === turn &&
      prior.source === source
        ? prior
        : this.replace(session, turn, source);
    const kind =
      event === 'PermissionRequest' || event === 'PreToolUse'
        ? 'approval'
        : event === 'UserPromptSubmit' || event === 'SessionStart'
          ? 'preparation'
          : 'hook';
    const lease = cycle.leases.acquire(kind, signal);
    if (!lease) return;
    return {
      signal: lease.signal,
      current: () =>
        this.active === cycle &&
        this.generation === cycle.generation &&
        !cycle.closing &&
        lease.current(),
      close: () => lease.close(),
    };
  }
  finish() {
    const prior = this.active;
    if (!prior) return;
    this.active = undefined;
    prior.closing = true;
    prior.leases.close();
  }
}
