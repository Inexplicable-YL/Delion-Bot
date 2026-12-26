import { HookCycles } from '../turn/execution/leases/hook-cycle';
import { HookTurnContext } from './turn-context';
import type { ValidateRewrite } from './rewrite';
import { planRules, receives } from './plan';
import {
  hookSettingsSchema,
  type HookEvent,
  type HookSettings,
} from '../../protocol/hook-preferences';
import { HookArtifacts } from './artifacts';
import {
  authorizationGeneration,
  policyOwner,
  HookPermissionStore,
  type PermissionChanges,
} from './permission-updates';
import { TurnHookFiles } from './config';
import { HookTranscripts, type TranscriptSource } from './transcript';
import type { HookNotice } from './display';
import { dispatch } from './dispatch';
import {
  combine,
  isFinalEvent,
  type Handler,
  type HookDecision,
  type HookInput,
  type HookMetadata,
  type HookPayload,
} from './events';
import { readHookSetting } from './settings';
import { recordRuns } from './audit';

export { hookHistory } from './audit';
export { hookSettings } from './settings';
export type { HookPayload } from './events';

const idleMs = 30 * 60 * 1000;
type EndReason = 'close' | 'archive' | 'clear' | 'shutdown' | 'idle_timeout';

export class SessionHooks {
  private readonly cycles = new HookCycles();
  private readonly terminalCycles = new HookCycles();
  private started = false;
  private readonly context = new HookTurnContext();
  private pendingContext = '';
  private controller = new AbortController();
  private turnId?: string;
  private raw?: string;
  private settings?: HookSettings;
  private readonly files: TurnHookFiles;
  readonly permissions: HookPermissionStore;
  private artifacts: HookArtifacts;
  private idle?: NodeJS.Timeout;
  private closing?: Promise<void>;
  private starting = false;
  private restartAfterCompact = false;
  private promptId?: string;
  private owners = new Set<string>();
  private admission?: { done: Promise<void>; resolve: () => void };
  private readonly shutdown = new AbortController();
  private forkSeen = false;
  private readonly active = new Set<Promise<HookDecision>>();
  private readonly children = new Set<string>();
  private busy = false;
  private compacting = false;
  private deferredCompact = false;
  private rollback?: {
    started: boolean;
    owners: Set<string>;
    context: string;
    restart: boolean;
    forkSeen: boolean;
    turnId?: string;
    promptId?: string;
  };
  private stopReason?: string;

  constructor(
    readonly sessionId: string,
    readonly cwd: string,
    readonly parentId: string | null,
    readonly projectId: string | null,
    private readonly metadata: () => HookMetadata,
    private readonly interrupt?: (reason: string) => void,
    private readonly messages?: () => TranscriptSource | undefined,
    private readonly display?: (notice: HookNotice) => void,
  ) {
    this.artifacts = new HookArtifacts(sessionId);
    this.files = new TurnHookFiles(projectId, cwd);
    this.permissions = new HookPermissionStore(cwd, projectId, sessionId);
  }

  get admitting() {
    return this.admission?.done;
  }

  reserveTurn() {
    if (this.admission || this.busy || this.starting) throw new Error('HOOK_TURN_PENDING');
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    this.admission = { done: promise, resolve };
    clearTimeout(this.idle);
    return promise;
  }

  async rollbackTurn() {
    const checkpoint = this.rollback;
    if (checkpoint && !this.closing) {
      this.started = checkpoint.started;
      this.owners = checkpoint.owners;
      this.pendingContext = checkpoint.context;
      this.restartAfterCompact = checkpoint.restart;
      this.forkSeen = checkpoint.forkSeen;
      this.turnId = checkpoint.turnId;
      this.promptId = checkpoint.promptId;
      this.stopReason = undefined;
      if (!checkpoint.started) {
        this.files.close();
        await this.artifacts.close();
        this.artifacts = new HookArtifacts(this.sessionId);
      }
    }
    this.context.finish(false);
    this.finish();
  }

  releaseTurn() {
    this.rollback = undefined;
    this.admission?.resolve();
    this.admission = undefined;
  }

  get signal() {
    return this.controller.signal;
  }
  get halted() {
    return this.stopReason;
  }
  get currentTurn() {
    return this.turnId;
  }
  get currentPrompt() {
    return this.promptId;
  }

  cancel() {
    this.controller.abort();
  }

  private rules() {
    const raw = readHookSetting('agent-hooks');
    if (raw !== this.raw) {
      this.settings = raw ? hookSettingsSchema.parse(JSON.parse(raw)) : undefined;
      this.raw = raw;
    }
    return planRules(this, this.settings, this.files.active());
  }

  permits(grant: HookDecision['authorization']) {
    if (!grant || authorizationGeneration(grant.owner) !== grant.generation) return false;
    return this.rules().some(
      (handler) => handler.allowApproval && policyOwner(handler) === grant.owner,
    );
  }

  permissionPolicy(input: HookPayload) {
    return this.permissions.resolve(
      { ...input, shell: input.shell ?? this.metadata().shell },
      this.rules(),
    );
  }

  updatePermissions(changes: PermissionChanges[]) {
    this.permissions.update(changes, this.rules());
  }

  handlesInput() {
    return this.rules().some(
      (rule) => rule.event === 'UserPromptSubmit' || rule.event === 'SessionStart',
    );
  }

  private async loadFiles() {
    const errors = await this.files.refresh();
    if (errors.length)
      recordRuns(
        errors.slice(0, 8).map(({ origin, message }) => ({
          at: Date.now(),
          sessionId: this.sessionId,
          turnId: this.turnId,
          duration: 0,
          name: 'hooks.json',
          origin,
          event: 'SessionStart',
          status: 'error',
          message,
        })),
      );
  }

  async begin(turnId: string, resumed: boolean, forked = false, external?: AbortSignal) {
    if (this.starting) throw new Error('HOOK_TURN_PENDING');
    if (this.busy) {
      if (this.turnId !== turnId) throw new Error('HOOK_TURN_PENDING');
      this.signal.throwIfAborted();
      return;
    }
    this.starting = true;
    clearTimeout(this.idle);
    try {
      this.controller = new AbortController();
      const signal = external ? AbortSignal.any([external, this.signal]) : this.signal;
      if (this.closing) await this.closing;
      signal.throwIfAborted();
      if (this.admission)
        this.rollback = {
          started: this.started,
          owners: this.owners,
          context: this.pendingContext,
          restart: this.restartAfterCompact,
          forkSeen: this.forkSeen,
          turnId: this.turnId,
          promptId: this.promptId,
        };
      this.busy = true;
      this.turnId = turnId;
      this.promptId = turnId;
      this.stopReason = undefined;
      await this.loadFiles();
      signal.throwIfAborted();
      const rules = this.rules();
      const owners = new Set(rules.map(policyOwner));
      const source = this.restartAfterCompact
        ? 'compact'
        : forked && !this.forkSeen
          ? 'fork'
          : resumed
            ? 'resume'
            : 'startup';
      this.context.begin(turnId, source);
      const all = !this.started || this.restartAfterCompact;
      const selected = rules.filter(
        (rule) => rule.event === 'SessionStart' && (all || !this.owners.has(policyOwner(rule))),
      );
      if (selected.length) {
        const decision = await this.run(selected, 'SessionStart', { source }, signal);
        signal.throwIfAborted();
        if (decision.block) throw new Error(decision.block);
      }
      this.started = true;
      this.owners = owners;
      this.forkSeen ||= forked;
      this.restartAfterCompact = false;
    } catch (error) {
      this.context.finish(false);
      this.finish();
      if (!this.started) await this.end();
      throw error;
    } finally {
      this.starting = false;
    }
  }

  async submit(prompt: string, source: string, promptId?: string, signal?: AbortSignal) {
    const cancellation = signal ? AbortSignal.any([this.signal, signal]) : this.signal;
    cancellation.throwIfAborted();
    const decision = await this.emit(
      source === 'subagent' ? 'SubagentStart' : 'UserPromptSubmit',
      { prompt, source, prompt_id: promptId ?? this.promptId },
      cancellation,
    );
    cancellation.throwIfAborted();
    if (decision.block) throw new Error(decision.block);
    this.context.prompt(source);
    if (promptId) this.promptId = promptId;
    return decision.context ? '\n\n<hook_context>\n' + decision.context + '\n</hook_context>' : '';
  }

  finish() {
    this.cycles.finish();
    this.terminalCycles.finish();
    this.context.finish(true);
    this.busy = false;
    this.scheduleIdle();
  }

  private scheduleIdle() {
    clearTimeout(this.idle);
    if (!this.started || this.busy || this.compacting || this.children.size || this.closing) return;
    this.idle = setTimeout(() => {
      void this.end('idle_timeout')?.catch((error: unknown) => console.error(error));
    }, idleMs);
    this.idle.unref();
  }

  childStarted(id: string) {
    clearTimeout(this.idle);
    this.children.add(id);
  }

  childFinished(id: string) {
    this.children.delete(id);
    this.scheduleIdle();
  }

  async beforeCompact(
    trigger: string,
    customInstructions: string | undefined,
    signal: AbortSignal,
  ) {
    clearTimeout(this.idle);
    this.compacting = true;
    if (this.closing) await this.closing;
    if (!this.busy) await this.loadFiles();
    const decision = await this.emit(
      'PreCompact',
      { trigger, custom_instructions: customInstructions ?? '' },
      signal,
    );
    if (!signal.aborted && trigger !== 'manual' && decision.defer && !decision.halt) {
      const force = this.deferredCompact;
      this.deferredCompact = !force;
      if (force) return {};
    }
    if (decision.block || signal.aborted) this.compactionFinished();
    return decision;
  }

  compactionFinished() {
    this.compacting = false;
    if (!this.started && !this.busy) this.files.close();
    this.scheduleIdle();
  }

  async afterCompact(trigger: string, summary: string) {
    try {
      this.deferredCompact = false;
      this.restartAfterCompact = true;
      const signal = this.busy ? this.signal : undefined;
      const decision = await this.emit(
        'PostCompact',
        { trigger, summary, compact_summary: summary },
        signal,
      );
      if (decision.halt || signal?.aborted || !this.busy) return;
      const resumed = await this.emit('SessionStart', { source: 'compact' }, signal);
      if (signal?.aborted) return;
      if (resumed.block) {
        this.stopReason = resumed.block;
        this.interrupt?.(resumed.block);
        return;
      }
      this.restartAfterCompact = false;
    } finally {
      this.compactionFinished();
    }
  }

  abortShutdown() {
    this.shutdown.abort();
    this.cancel();
  }

  end(reason: EndReason = 'close') {
    clearTimeout(this.idle);
    this.cancel();
    this.deferredCompact = false;
    this.rollback = undefined;
    if (this.closing) return this.closing;
    if (!this.started && !this.active.size && !this.turnId && !this.artifacts.used) return;
    this.closing = this.close(reason).finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }

  private async close(reason: EndReason) {
    const started = this.started;
    const metadata = started ? this.metadata() : undefined;
    const messages = started ? this.messages?.() : undefined;
    this.started = false;
    this.busy = false;
    try {
      await Promise.allSettled(this.active);
      if (!started) return;
      if (this.owners.size) await this.loadFiles();
      const rules = this.rules().filter(
        (rule) => rule.event === 'SessionEnd' && this.owners.has(policyOwner(rule)),
      );
      if (rules.length)
        await this.run(
          rules,
          'SessionEnd',
          { source: reason, reason },
          this.shutdown.signal,
          metadata,
          messages,
        );
    } finally {
      this.cycles.finish();
      this.terminalCycles.finish();
      this.pendingContext = '';
      this.owners.clear();
      this.permissions.clear();
      this.files.close();
      this.context.reset();
      this.restartAfterCompact = false;
      this.turnId = undefined;
      this.promptId = undefined;
      await this.artifacts.close();
      this.artifacts = new HookArtifacts(this.sessionId);
    }
  }

  takeContext() {
    const context = this.pendingContext;
    this.pendingContext = '';
    return context;
  }

  emit(
    event: HookEvent,
    data: HookPayload = {},
    signal?: AbortSignal,
    validate?: ValidateRewrite,
  ): Promise<HookDecision> {
    this.context.note(event, data);
    const rules = this.rules().filter((rule) => receives(rule, event));
    if (!rules.length) return Promise.resolve({});
    return this.run(rules, event, data, signal, undefined, undefined, validate);
  }

  private async run(
    rules: Handler[],
    event: HookEvent,
    data: HookPayload,
    signal?: AbortSignal,
    metadata = this.metadata(),
    messages?: TranscriptSource,
    validate?: ValidateRewrite,
  ) {
    const input: HookInput = {
      ...metadata,
      hook_event_name: event,
      turn: this.context.snapshot(this.children.size),
      ...(event === 'SessionEnd' && { last_turn: this.context.last() }),
      session_id: this.sessionId,
      parent_session_id: this.parentId,
      project_id: this.projectId,
      turn_id: this.turnId,
      prompt_id: this.promptId,
      cwd: this.cwd,
      ...data,
    };
    const transcripts = new HookTranscripts(
      rules.some((rule) => rule.format && rule.format !== 'native')
        ? (messages ?? this.messages?.())
        : undefined,
      this.artifacts,
    );
    const final = isFinalEvent(event);
    const group = final ? this.terminalCycles : this.cycles;
    const cycle = group.open(
      this.sessionId,
      this.turnId,
      final ? this.shutdown.signal : this.signal,
      event,
      signal,
    );
    const cancelled = (): HookDecision =>
      event === 'PermissionRequest' ||
      event === 'PreToolUse' ||
      event === 'UserPromptSubmit' ||
      event === 'SessionStart'
        ? { block: 'HOOK_CANCELLED' }
        : {};
    if (!cycle) return cancelled();
    const pending = dispatch(
      input,
      rules,
      this.artifacts,
      transcripts,
      cycle.signal,
      this.display,
      validate,
    );
    this.active.add(pending);
    try {
      const decision = await pending;
      if (!cycle.current() || input.turn_id !== this.turnId) return cancelled();
      if (decision.halt && !isFinalEvent(event)) {
        this.stopReason = decision.block ?? 'HOOK_STOPPED';
        if (this.busy && !this.starting) this.interrupt?.(this.stopReason);
      }
      if (decision.context && (event === 'SessionStart' || event === 'PostCompact')) {
        this.pendingContext = combine(this.pendingContext, decision.context) ?? '';
        delete decision.context;
      }
      return decision;
    } finally {
      cycle.close();
      this.active.delete(pending);
    }
  }
}
