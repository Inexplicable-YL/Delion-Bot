import type { Api, Model } from '@earendil-works/pi-ai';
import { waitFor } from '../source';
type Phase = 'ready' | 'preparing' | 'published' | 'responding' | 'streaming' | 'closed';
type Fault = 'concurrent' | 'late' | 'route' | 'cancelled' | 'callback';
type Route = Pick<Model<Api>, 'id' | 'api' | 'provider' | 'baseUrl'>;
function routeOf(model: Route): Route {
  return { api: model.api, id: model.id, provider: model.provider, baseUrl: model.baseUrl };
}
function matches(a: Route, b: Route) {
  return a.api === b.api && a.id === b.id && a.provider === b.provider && a.baseUrl === b.baseUrl;
}
export class DispatchOwnership {
  private phase: Phase = 'ready';
  private route: Route;
  private generation = 0;
  private rejected = 0;
  private failed = 0;
  private cancelled = 0;
  private fault?: Fault;
  private streaming = false;
  private pending?: AbortController;
  private active = 0;
  private peak = 0;
  constructor(
    private readonly model: Route,
    private readonly parent: AbortSignal,
  ) {
    this.route = routeOf(model);
  }
  get closed() {
    return this.phase === 'closed' || this.parent.aborted;
  }
  private reject(reason: Fault): never {
    this.fault ??= reason;
    this.rejected++;
    throw new Error('Provider request is no longer current: ' + reason);
  }
  private verify(route: Route) {
    this.parent.throwIfAborted();
    if (this.phase === 'closed') this.reject('late');
    if (!matches(this.model, this.route) || !matches(route, this.route)) this.reject('route');
  }
  reserve(route: Route) {
    this.verify(route);
    if (this.streaming) this.reject('late');
    if (this.pending) this.reject('concurrent');
    const owner = new AbortController();
    const signal = AbortSignal.any([this.parent, owner.signal]);
    const generation = ++this.generation;
    this.pending = owner;
    this.phase = 'preparing';
    const current = () => {
      signal.throwIfAborted();
      this.verify(route);
      if (this.pending !== owner || generation !== this.generation) this.reject('late');
    };
    return {
      signal,
      current,
      commit: () => {
        current();
        this.pending = undefined;
        this.phase = 'published';
      },
      release: () => {
        if (this.pending === owner) {
          this.pending = undefined;
          this.phase = 'ready';
        }
        owner.abort();
      },
    };
  }
  response(route: Route) {
    if (this.closed) return false;
    this.verify(route);
    if (this.pending) this.reject('concurrent');
    if (!this.streaming) this.phase = 'responding';
    return true;
  }
  stream(route?: Route) {
    if (this.closed) return false;
    if (route) this.verify(route);
    if (this.pending) this.reject('concurrent');
    this.phase = 'streaming';
    this.streaming = true;
    return true;
  }
  async invoke<T>(value: Promise<T>, signal: AbortSignal = this.parent) {
    this.active++;
    this.peak = Math.max(this.peak, this.active);
    try {
      return await waitFor(value, signal);
    } catch (error) {
      if (signal.aborted) {
        this.cancelled++;
        this.fault ??= 'cancelled';
      } else {
        this.failed++;
        this.fault ??= 'callback';
      }
      throw error;
    } finally {
      this.active--;
    }
  }
  close() {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.pending?.abort();
    this.pending = undefined;
  }
  snapshot() {
    return {
      phase: this.phase,
      payloads: this.generation,
      failed: this.failed,
      cancelled: this.cancelled,
      rejected: this.rejected,
      fault: this.fault,
      activeCallbacks: this.active,
      peakCallbacks: this.peak,
    };
  }
}
