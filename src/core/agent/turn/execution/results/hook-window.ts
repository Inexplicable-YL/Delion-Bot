export class HookWindow {
  private readonly pending = new Set<AbortController>();
  private current = 0;
  open(...signals: (AbortSignal | undefined)[]) {
    const generation = this.current;
    const controller = new AbortController();
    this.pending.add(controller);
    const available = signals.filter((signal): signal is AbortSignal => signal !== undefined);
    const signal = AbortSignal.any([controller.signal, ...available]);
    const live = () =>
      this.current === generation && this.pending.has(controller) && !signal.aborted;
    const close = () => {
      if (!this.pending.delete(controller)) return;
      controller.abort();
    };
    return { signal, live, close };
  }
  reset() {
    this.current++;
    const old = Array.from(this.pending);
    this.pending.clear();
    for (const pending of old) pending.abort();
  }
}
