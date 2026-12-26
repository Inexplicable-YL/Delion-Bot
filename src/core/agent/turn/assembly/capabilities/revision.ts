export interface CapabilityRevision {
  revision: () => number;
  signal: () => AbortSignal;
}
export class CapabilityChanges implements CapabilityRevision {
  private generation = 0;
  private controller = new AbortController();
  readonly revision = () => this.generation;
  readonly signal = () => this.controller.signal;
  advance() {
    const old = this.controller;
    this.controller = new AbortController();
    this.generation++;
    old.abort(new Error('The capability source changed during execution.'));
  }
}
export class PublicationRevision {
  private controller = new AbortController();
  private upstream?: AbortSignal;
  private combined?: AbortSignal;
  local() {
    return this.controller.signal;
  }
  current(source?: () => AbortSignal) {
    if (!source) return this.controller.signal;
    const revision = source();
    if (this.upstream !== revision || !this.combined) {
      this.upstream = revision;
      this.combined = AbortSignal.any([revision, this.controller.signal]);
    }
    return this.combined;
  }
  replace() {
    const prior = this.controller;
    this.controller = new AbortController();
    this.upstream = undefined;
    this.combined = undefined;
    prior.abort(new Error('The active tool catalog changed.'));
  }
}
