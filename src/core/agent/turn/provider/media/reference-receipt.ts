import { channel } from 'node:diagnostics_channel';
import type { ReferenceLease, ReferencePolicy, ReferenceRejection } from './reference-policy';
const events = channel('nisyro.agent.request.reference');
interface Scope {
  lease: ReferenceLease;
  policy: ReferencePolicy;
  references: ReadonlyMap<string, string>;
  evict: (key: string, url: string) => boolean;
}
export class ReferenceReceipt {
  private finished = false;
  constructor(private input: Scope) {}
  accept() {
    if (this.finished) return;
    this.finished = true;
    this.input.policy.accepted(this.input.lease);
  }
  reject(reason: ReferenceRejection) {
    if (this.finished) return false;
    this.finished = true;
    const { lease, policy, references, evict } = this.input;
    let removed = 0;
    for (const [key, url] of references) if (evict(key, url)) removed++;
    const state = policy.rejected(lease, reason);
    if (events.hasSubscribers)
      events.publish({ reason, removed, unique: references.size, stale: !state, ...state });
    return true;
  }
}
