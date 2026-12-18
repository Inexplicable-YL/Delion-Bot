import { AsyncLocalStorage } from 'node:async_hooks';

type ReadState = { cursor?: number; collected?: boolean };
type PendingRead = { state: ReadState; apply: (state: ReadState) => void };
const pending = new AsyncLocalStorage<ProgramTaskReads>();

export class ProgramTaskReads {
  readonly reads = new Map<string, PendingRead>();
  readonly notifications = new Set<() => void>();

  [Symbol.dispose]() {
    for (const notify of this.notifications) notify();
    this.notifications.clear();
    this.reads.clear();
  }

  run<T>(execute: () => T) {
    return pending.run(this, execute);
  }
  commit() {
    for (const { apply, state } of this.reads.values()) apply(state);
    this.reads.clear();
  }
}

export function afterTaskReads(notify: () => void) {
  const program = pending.getStore();
  if (program) program.notifications.add(notify);
  else notify();
}

export function pendingTaskRead(id: string) {
  return pending.getStore()?.reads.get(id)?.state;
}

export function recordTaskRead(id: string, state: ReadState, apply: (state: ReadState) => void) {
  if (state.cursor === undefined && !state.collected) return;
  const reads = pending.getStore()?.reads;
  if (!reads) {
    apply(state);
    return;
  }
  reads.set(id, { state: { ...reads.get(id)?.state, ...state }, apply });
}
