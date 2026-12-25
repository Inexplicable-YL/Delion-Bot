import type { RecoveryScope, RecoveryAnchor } from './anchor';
import { recoveryAnchor } from './anchor';
import { channel } from 'node:diagnostics_channel';
import { waitFor } from '../../../provider/source';
import { checkpointSuggestions } from '../../suggestions/checkpoint';
export type RecoverySections = Record<string, string | null>;
type Recover = (
  details: unknown,
  budget: number,
  signal: AbortSignal,
  branch: RecoveryScope['branch'],
  system?: RecoveryScope['system'],
) => Promise<RecoverySections>;
interface Active {
  controller: AbortController;
  key: string;
}
interface Revision {
  key: string;
  sections: RecoverySections;
}
const events = channel('nisyro.agent.context.recovery');
function report(
  outcome: 'hit' | 'published' | 'superseded' | 'cancelled' | 'failed' | 'expired',
  start: number,
  scope: RecoveryScope,
  sections?: RecoverySections,
) {
  if (!events.hasSubscribers) return;
  const bytes = Object.values(sections ?? {}).reduce(
    (sum, text) => sum + (text ? Buffer.byteLength(text) : 0),
    0,
  );
  events.publish({
    outcome,
    elapsedMs: Math.round(performance.now() - start),
    budget: scope.budget,
    bytes,
    sections: Object.values(sections ?? {}).filter(Boolean).length,
  });
}
function limits(scope: RecoveryScope, anchor: RecoveryAnchor) {
  const { budget, branch } = scope;
  const suggestions = anchor.changed
    ? undefined
    : checkpointSuggestions(branch, Math.min(1024, Math.floor(budget / 5)));
  return {
    suggestions,
    workspace: budget - (suggestions ? Buffer.byteLength(suggestions) + 1 : 0),
  };
}
function project(sections: RecoverySections, suggestions: string | undefined) {
  const output: RecoverySections = {};
  for (const [key, value] of Object.entries(sections)) {
    if (key !== 'project_context' && key !== 'recovered_workspace') continue;
    if (typeof value === 'string' || value === null) output[key] = value;
  }
  if (suggestions) output.checkpoint_checks = suggestions;
  return output;
}
export class ContextRecovery {
  private cached?: Revision;
  private active?: Active;
  constructor(
    private load: Recover,
    private timeout = 9000,
  ) {}
  reset() {
    const active = this.active;
    this.active = undefined;
    this.cached = undefined;
    active?.controller.abort();
  }
  async resolve(scope: RecoveryScope, current: () => RecoveryScope, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const start = performance.now();
    const anchor = recoveryAnchor(scope);
    if (!anchor) {
      this.reset();
      return;
    }
    const previous = this.active;
    this.active = undefined;
    previous?.controller.abort(new Error('Workspace recovery superseded'));
    if (anchor.cacheable && this.cached?.key === anchor.key) {
      const sections = { ...this.cached.sections };
      report('hit', start, scope, sections);
      return sections;
    }
    this.cached = undefined;
    const controller = new AbortController();
    const active = { controller, key: anchor.key };
    this.active = active;
    const deadline = AbortSignal.timeout(this.timeout);
    const cancellation = AbortSignal.any(
      signal ? [signal, controller.signal, deadline] : [controller.signal, deadline],
    );
    try {
      const { suggestions, workspace } = limits(scope, anchor);
      cancellation.throwIfAborted();
      const pending = this.load(
        anchor.item.details,
        workspace,
        cancellation,
        scope.branch,
        scope.system,
      );
      const result = await waitFor(pending, cancellation);
      cancellation.throwIfAborted();
      if (this.active !== active || recoveryAnchor(current())?.key !== active.key) {
        controller.abort(new Error('Workspace recovery target changed'));
        controller.signal.throwIfAborted();
      }
      const sections = project(result, suggestions);
      if (anchor.cacheable) this.cached = { key: active.key, sections };
      report('published', start, scope, sections);
      return { ...sections };
    } catch (error) {
      if (signal?.aborted) {
        report('cancelled', start, scope);
        signal.throwIfAborted();
      }
      if (controller.signal.aborted) {
        report('superseded', start, scope);
        throw error;
      }
      if (deadline.aborted) {
        report('expired', start, scope);
        return;
      }
      report('failed', start, scope);
      throw error;
    } finally {
      if (this.active === active) this.active = undefined;
      controller.abort();
    }
  }
}
