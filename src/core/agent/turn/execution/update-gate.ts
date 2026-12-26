import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { InvocationEvents } from './invocation-events';
type Listener = NonNullable<Parameters<ToolDefinition['execute']>[3]>;
export class UpdateGate {
  private generation = 0;
  private closed = false;
  constructor(
    private readonly listener: Listener | undefined,
    private readonly current: () => boolean,
    private readonly events: InvocationEvents,
  ) {}
  begin(): Listener | undefined {
    if (!this.listener || this.closed) return;
    const generation = ++this.generation;
    return (update) => {
      if (this.closed || generation !== this.generation || !this.current()) {
        this.events.update('obsolete');
        return;
      }
      if (!update || !Array.isArray(update.content)) {
        this.events.update('muted');
        return;
      }
      this.events.update('sent');
      return this.listener?.(update);
    };
  }
  invalidate() {
    this.generation++;
  }
  close() {
    this.closed = true;
    this.invalidate();
  }
}
