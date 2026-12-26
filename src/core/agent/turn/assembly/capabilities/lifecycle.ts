import { channel } from 'node:diagnostics_channel';
import type { ExecutionMode } from '../../../sandbox/mode';
import type { CapabilityInventory } from './inventory';
const events = channel('nisyro.agent.turn.capabilities');
interface PublicationInput {
  owner: string;
  mode: ExecutionMode;
  route: string;
  inventory: CapabilityInventory;
  revision?: number;
  program: boolean;
}
interface Published extends PublicationInput {
  published: number;
  version: number;
}
type Change = 'initial' | 'mode' | 'route' | 'connectors' | 'bindings' | 'recovery';
function reason(before: Published | undefined, after: PublicationInput, recovery: boolean): Change {
  if (!before) return 'initial';
  if (recovery) return 'recovery';
  if (before.mode !== after.mode) return 'mode';
  if (before.revision !== after.revision) return 'connectors';
  if (before.route !== after.route) return 'route';
  return 'bindings';
}
export class CapabilityLifecycle {
  private published?: Published;
  private version = 0;
  private invalidated = false;
  private failed = 0;
  constructor(private now: () => number = () => performance.now()) {}
  get inventory() {
    return this.published?.inventory;
  }
  prepare(input: PublicationInput) {
    const began = this.now();
    const prior = this.published;
    const change = reason(prior, input, this.invalidated);
    const delta = input.inventory.compare(prior?.inventory);
    let settled = false;
    const publish = (outcome: 'published' | 'failed' | 'superseded') => {
      if (!events.hasSubscribers) return;
      const now = this.now();
      events.publish({
        sessionId: input.owner,
        mode: input.mode,
        program: input.program,
        version: this.version,
        change,
        outcome,
        delta,
        failed: this.failed,
        inventory: input.inventory.snapshot(),
        elapsedMs: Math.max(0, Math.round(now - began)),
        previousAgeMs: prior ? Math.max(0, Math.round(began - prior.published)) : undefined,
      });
    };
    const current = () => !settled && prior === this.published;
    return {
      current,
      commit: () => {
        if (!current()) throw new Error('Capability publication superseded');
        settled = true;
        this.version++;
        this.published = { ...input, version: this.version, published: this.now() };
        this.invalidated = false;
        publish('published');
      },
      fail: (uncertain: boolean) => {
        if (settled) return;
        settled = true;
        this.failed++;
        if (uncertain) this.invalidated = true;
        publish(prior === this.published ? 'failed' : 'superseded');
      },
    };
  }
}
