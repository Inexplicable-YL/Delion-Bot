import { AsyncLocalStorage } from 'node:async_hooks';

type ReadState = { cursor?: number; collected?: boolean };
type PendingRead = { state: ReadState; apply: (state: ReadState) => void };
const pending = new AsyncLocalStorage<Map<string, PendingRead>>();

export class ProgramTaskReads {
  private readonly reads = new Map<string, PendingRead>();
  run<T>(execute: () => T) {
    return pending.run(this.reads, execute);
  }
  commit() {
    for (const { apply, state } of this.reads.values()) apply(state);
    this.reads.clear();
  }
}

export function pendingTaskRead(id: string) {
  return pending.getStore()?.get(id)?.state;
}

export function recordTaskRead(id: string, state: ReadState, apply: (state: ReadState) => void) {
  if (state.cursor === undefined && !state.collected) return;
  const reads = pending.getStore();
  if (!reads) {
    apply(state);
    return;
  }
  reads.set(id, { state: { ...reads.get(id)?.state, ...state }, apply });
}
