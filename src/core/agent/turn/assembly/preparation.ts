import { waitFor } from '../provider/source';
import { modelIdentity, type ModelKey } from './prefix';
import type { ExecutionMode } from '../../sandbox/mode';
interface Source {
  readonly fresh?: boolean;
  readonly epoch: number;
  readonly mode: ExecutionMode | undefined;
  readonly ptc: boolean;
}
interface Dependencies<T> {
  catalog: Source;
  currentMode: () => ExecutionMode;
  load: (signal: AbortSignal) => Promise<ExecutionMode>;
  readScripts?: (signal: AbortSignal) => Promise<T>;
  model: ModelKey;
  branch: () => string | null;
}
interface Ready<T> {
  mode: ExecutionMode;
  epoch: number;
  scripts: T | undefined;
  refresh: boolean;
  attempts: number;
}
export class RequestPreparation {
  private running?: AbortController;
  private invalidation = 0;
  private scriptsAt?: { epoch: number; route: string; generation: number };
  reset() {
    this.invalidation++;
    this.scriptsAt = undefined;
    this.running?.abort(new Error('Request context was replaced during preparation'));
  }
  async prepare<T, R>(
    dependencies: Dependencies<T>,
    signal: AbortSignal | undefined,
    materialize: (ready: Ready<T>) => () => R,
  ) {
    signal?.throwIfAborted();
    const previous = this.running;
    const lease = new AbortController();
    this.running = lease;
    previous?.abort(new Error('Request preparation superseded'));
    const cancellation = signal ? AbortSignal.any([signal, lease.signal]) : lease.signal;
    const { catalog, model, readScripts, branch } = dependencies;
    try {
      for (let attempt = 1; attempt <= 6; attempt++) {
        cancellation.throwIfAborted();
        const route = modelIdentity(model);
        const generation = this.invalidation;
        const mode = await waitFor(dependencies.load(cancellation), cancellation);
        cancellation.throwIfAborted();
        const epoch = catalog.epoch;
        const program = catalog.ptc;
        const head = branch();
        const valid = () => {
          cancellation.throwIfAborted();
          return (
            generation === this.invalidation &&
            catalog.epoch === epoch &&
            catalog.fresh !== false &&
            catalog.mode === mode &&
            dependencies.currentMode() === mode &&
            catalog.ptc === program &&
            route === modelIdentity(model) &&
            head === branch()
          );
        };
        if (!valid()) continue;
        const cached = this.scriptsAt;
        const refresh = Boolean(
          readScripts &&
          program &&
          (!cached ||
            cached.route !== route ||
            cached.generation !== generation ||
            cached.epoch !== epoch),
        );
        const scripts =
          readScripts && refresh
            ? await waitFor(readScripts(cancellation), cancellation)
            : undefined;
        if (!valid()) continue;
        const publish = materialize({ mode, epoch, scripts, refresh, attempts: attempt });
        if (!valid()) continue;
        const result = publish();
        if (refresh) this.scriptsAt = { epoch, route, generation };
        if (!program) this.scriptsAt = undefined;
        return result;
      }
      throw new Error('Request context changed repeatedly during preparation');
    } finally {
      if (this.running === lease) this.running = undefined;
      lease.abort();
    }
  }
}
