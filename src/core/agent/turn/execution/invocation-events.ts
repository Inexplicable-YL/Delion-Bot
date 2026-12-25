import { channel } from 'node:diagnostics_channel';
const events = channel('nisyro.agent.turn.invocation');
export type InvocationDisposition =
  'completed' | 'failed' | 'revoked' | 'cancelled' | 'blocked' | 'threw';
interface Identity {
  sessionId?: string;
  turnId?: string;
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
}
interface Counters {
  sent: number;
  obsolete: number;
  muted: number;
  revisions: number;
  executions: number;
}
export class InvocationEvents {
  private readonly started = performance.now();
  private readonly updates: Counters = {
    sent: 0,
    obsolete: 0,
    muted: 0,
    revisions: 0,
    executions: 0,
  };
  private executionStart?: number;
  private lastUpdate?: number;
  private firstUpdate?: number;
  private completed = false;
  private activeMs = 0;
  private approvalMs = 0;
  constructor(private readonly identity: Identity) {}
  async approval<T>(work: () => Promise<T>) {
    const start = performance.now();
    try {
      return await work();
    } finally {
      this.approvalMs += Math.max(0, performance.now() - start);
    }
  }
  revision() {
    this.updates.revisions++;
  }
  begin() {
    this.executionStart = performance.now();
    this.updates.executions++;
  }
  end() {
    if (this.executionStart === undefined) return;
    this.activeMs += Math.max(0, performance.now() - this.executionStart);
    this.executionStart = undefined;
  }
  update(kind: 'sent' | 'obsolete' | 'muted') {
    this.updates[kind]++;
    if (kind !== 'sent') return;
    const now = performance.now();
    this.firstUpdate ??= now;
    this.lastUpdate = now;
  }
  finish(disposition: InvocationDisposition) {
    if (this.completed) return;
    this.completed = true;
    this.end();
    if (!events.hasSubscribers) return;
    const now = performance.now();
    events.publish({
      ...this.identity,
      disposition,
      elapsedMs: Math.round(now - this.started),
      approvalMs: Math.round(this.approvalMs),
      executionMs: Math.round(this.activeMs),
      firstUpdateMs:
        this.firstUpdate === undefined ? undefined : Math.round(this.firstUpdate - this.started),
      lastUpdateMs:
        this.lastUpdate === undefined ? undefined : Math.round(this.lastUpdate - this.started),
      ...this.updates,
    });
  }
}
