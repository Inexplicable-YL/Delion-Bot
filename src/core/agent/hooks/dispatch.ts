import { changedArguments, markDiscarded, linkPermissionRuns } from './permission-audit';
import type { ValidateRewrite } from './rewrite';
import { commandStdin } from './stdin';
import { EventReport } from './event-report';
import { policyOwner, authorizationGeneration } from './permission-updates';
import { eventBudget, serialHandler } from './plan';
import { channel } from 'node:diagnostics_channel';
import { hostPorts } from '../../ports';
import { matchHandler, type MatchEvidence } from './matching';
import { availableHookActions, type HookRun } from '../../protocol/hook-preferences';
import { boundReplacement } from './replacement';
import { HookArtifacts } from './artifacts';
import { executeHook, type CommandResult } from './command';
import {
  combine,
  hookTarget,
  isPermission,
  isStop,
  type Handler,
  type HookDecision,
  type HookInput,
} from './events';
import { cleanText, commandDecision } from './output';
import { wireInput } from './wire';
import type { HookTranscripts } from './transcript';
import { makeNotice, type HookNotice } from './display';
import { randomUUID } from 'node:crypto';
import { recordRuns, traceInvocation, completeTrace } from './audit';
import type { AuditEntry, HookTrace } from '../../protocol/hook-audit';

const hookEvents = channel('nisyro.hook.event');
const hookRuns = channel('nisyro.hook.run');

export function blockedOnFailure(rule: Handler) {
  return (
    rule.onError === 'block' &&
    (availableHookActions(rule.event).includes('block') || rule.event === 'SessionStart')
  );
}

export function diagnostic(error: unknown) {
  if (error instanceof Error && /^[A-Z_0-9-]+$/.test(error.message)) return error.message;
  return 'HOOK_INVALID_OUTPUT';
}

export function interpret(
  rule: Handler,
  event: HookInput,
  match: MatchEvidence,
  output?: CommandResult,
): HookDecision | undefined {
  switch (rule.action) {
    case 'notice':
      return { notice: rule.value };
    case 'context':
      return isStop(rule.event) ? { followUp: rule.value } : { context: rule.value };
    case 'block':
      return { block: rule.value };
    case 'ask':
      return { ask: rule.value };
    case 'command': {
      if (!output) return;
      const adapter = wireInput(rule, event);
      const decision = adapter.restore(commandDecision(rule, adapter.view, output));
      const effective =
        decision.input && (decision.allow || decision.permissionChanges)
          ? matchHandler(rule, { ...event, tool_input: decision.input })
          : match;
      if (!match.approvable || !effective.approvable) {
        delete decision.allow;
        delete decision.permissionChanges;
      }
      return decision;
    }
  }
}

async function evaluate(
  rule: Handler,
  event: HookInput,
  signal: AbortSignal,
  run: HookRun,
  trace: HookTrace,
  transcripts: HookTranscripts,
  match: MatchEvidence,
) {
  if (signal.aborted)
    throw new Error(signal.reason?.name === 'TimeoutError' ? 'HOOK_TIMEOUT' : 'HOOK_CANCELLED');
  let output: CommandResult | undefined;
  if (rule.action === 'command') {
    const adapter = wireInput(rule, event);
    output = await executeHook(
      rule,
      event.cwd,
      commandStdin(await adapter.stdin(transcripts), event, rule.format ?? 'native', trace),
      signal,
      event.effort?.level,
      trace,
    );
    trace.stage = 'parse';
    run.exitCode = output.code;
  }
  return interpret(rule, event, match, output)!;
}

function outcome(decision: HookDecision): HookRun['status'] {
  if (decision.block || decision.halt || decision.defer) return 'blocked';
  if (decision.ask) return 'ask';
  return 'ok';
}

async function invoke(
  rule: Handler,
  event: HookInput,
  artifacts: HookArtifacts,
  signal: AbortSignal,
  transcripts: HookTranscripts,
  match: MatchEvidence,
  eventId: string,
  deadline: number,
  validate?: ValidateRewrite,
) {
  const trace = traceInvocation(event, rule, match, eventId, deadline);
  const run: AuditEntry = {
    trace,
    at: Date.now(),
    duration: 0,
    sessionId: event.session_id,
    turnId: event.turn_id,
    toolUseId: event.tool_use_id,
    ruleId: rule.id,
    target: hookTarget(rule.event, event).slice(0, 256),
    origin: 'origin' in rule ? rule.origin : 'settings',
    event: rule.event,
    name: rule.name,
    message: '',
    status: 'ok',
  };
  let decision: HookDecision;
  try {
    const owner = rule.allowApproval ? policyOwner(rule) : undefined;
    const generation = owner ? authorizationGeneration(owner) : 0;
    decision = await evaluate(rule, event, signal, run, trace, transcripts, match);
    if (decision.input && validate) {
      trace.stage = 'validate';
      decision.input = await validate(decision.input);
      trace.inputChanged = changedArguments(event.tool_input ?? {}, decision.input);
    }
    if (decision.allow && owner) decision.authorization = { owner, generation, runId: trace.id };
    if (decision.permissionChanges)
      for (const update of decision.permissionChanges) update.generation = generation;
    trace.stage = 'project';
    if (decision.result)
      decision.result = await boundReplacement(
        decision.result,
        artifacts,
        rule.additionalContextLimit,
        event.model,
      );
    for (const key of ['context', 'followUp'] as const) {
      const text = decision[key];
      if (text) {
        decision[key] = await artifacts.bound(text, rule.additionalContextLimit, event.model);
        trace.truncated ||= text !== decision[key];
      }
    }
    for (const key of ['block', 'ask', 'defer'] as const) {
      const reason = decision[key];
      if (reason) decision[key] = await artifacts.bound(reason, 2048, event.model);
    }
    if (decision.notice)
      decision.notice = await artifacts.bound(cleanText(decision.notice), 2048, event.model);
    run.status = outcome(decision);
    const message = decision.notice ?? decision.block ?? decision.ask ?? decision.defer;
    if (message && !decision.suppressOutput) run.message = cleanText(message).slice(0, 1024);
  } catch (error) {
    const code = diagnostic(error);
    trace.cause = code;
    run.message = code;
    run.status =
      code === 'HOOK_TIMEOUT' ? 'timeout' : code === 'HOOK_CANCELLED' ? 'cancelled' : 'error';
    decision =
      trace.stage === 'validate' || blockedOnFailure(rule)
        ? { block: rule.name + ': ' + code }
        : {};
  }
  completeTrace(trace, decision);
  run.duration = Date.now() - run.at;
  const { message: _message, name: _name, ...metrics } = run;
  hookRuns.publish(metrics);
  return { decision, run };
}

class Decisions {
  private readonly contexts: string[] = [];
  private readonly continuations: string[] = [];
  private readonly requests: string[] = [];
  private readonly runs: AuditEntry[] = [];
  private readonly merged: HookDecision = {};

  constructor(
    private readonly event: HookInput,
    private readonly artifacts: HookArtifacts,
    private readonly display?: (notice: HookNotice) => void,
  ) {}

  nextInput() {
    return this.merged.input ? { ...this.event, tool_input: this.merged.input } : this.event;
  }

  get stopped() {
    return !!(this.merged.halt || this.merged.block);
  }

  add({ decision, run }: Awaited<ReturnType<typeof invoke>>) {
    this.runs.push(run);
    if (decision.notice) {
      try {
        this.display?.(makeNotice(run, decision.notice));
        hostPorts().notifier.show(run.name, decision.notice);
      } catch {
        run.message = 'HOOK_NOTICE_UNAVAILABLE';
      }
    }
    if (decision.suppressOutput) this.merged.suppressOutput = true;
    if (decision.halt) this.merged.halt = true;
    if (decision.block) this.merged.block ??= decision.block;
    if (decision.defer) this.merged.defer ??= decision.defer;
    if (decision.ask) this.requests.push(decision.ask);
    if (decision.input) {
      delete this.merged.allow;
      delete this.merged.authorization;
      delete this.merged.permissionChanges;
    }
    if (decision.permissionChanges)
      this.merged.permissionChanges = [
        ...(this.merged.permissionChanges ?? []),
        ...decision.permissionChanges,
      ];
    if (decision.allow) {
      this.merged.allow = true;
      this.merged.authorization = decision.authorization;
    }
    if (decision.context) this.contexts.push(decision.context);
    if (decision.followUp) this.continuations.push(decision.followUp);
    if (decision.input) this.merged.input = decision.input;
    if (decision.result !== undefined) this.merged.result = decision.result;
  }

  async finish() {
    const decision = await this.resolve();
    if (this.event.hook_event_name === 'PermissionRequest') linkPermissionRuns(decision, this.runs);
    return decision;
  }

  private async resolve() {
    markDiscarded(this.runs, this.merged, this.requests.length > 0);
    recordRuns(this.runs);
    if (this.stopped || this.merged.defer) {
      const { halt, block, defer } = this.merged;
      return { halt, block: block ?? defer, defer: block ? undefined : defer };
    }
    const bound = async (values: string[]) => {
      const text = combine(...values);
      if (!text) return;
      return this.artifacts.bound(text, 16384, this.event.model);
    };
    if (this.requests.length) {
      delete this.merged.authorization;
      delete this.merged.allow;
      delete this.merged.permissionChanges;
      this.merged.ask = await bound(this.requests);
    }
    if (this.contexts.length) this.merged.context = await bound(this.contexts);
    if (this.continuations.length) this.merged.followUp = await bound(this.continuations);
    return this.merged;
  }
}

export async function dispatch(
  event: HookInput,
  handlers: Handler[],
  artifacts: HookArtifacts,
  transcripts: HookTranscripts,
  signal?: AbortSignal,
  display?: (notice: HookNotice) => void,
  validate?: ValidateRewrite,
): Promise<HookDecision> {
  const start = Date.now();
  const eventId = randomUUID();
  const name = event.hook_event_name;
  const timeout = eventBudget(name, handlers);
  const budget = AbortSignal.timeout(timeout);
  const deadline = signal ? AbortSignal.any([signal, budget]) : budget;
  const decisions = new Decisions(event, artifacts, display);
  let index = 0;
  const report = new EventReport(event, eventId, handlers.length);
  while (index < handlers.length && !decisions.stopped && !signal?.aborted) {
    const input = decisions.nextInput();

    const batch: { rule: Handler; match: MatchEvidence }[] = [];
    const first = handlers[index]!;
    const sequential = serialHandler(first, name);
    do {
      const rule = handlers[index]!;
      const match = matchHandler(rule, input);
      if (match.matched) batch.push({ rule, match });
      else report.unmatched(rule, match);
      index++;
    } while (
      !sequential &&
      index < handlers.length &&
      batch.length < 8 &&
      'origin' in handlers[index]!
    );
    const responses = await Promise.all(
      batch.map(({ rule, match }) =>
        invoke(
          rule,
          input,
          artifacts,
          deadline,
          transcripts,
          match,
          eventId,
          start + timeout,
          validate,
        ),
      ),
    );
    for (const response of responses) {
      report.completed(response.run);
      decisions.add(response);
    }
  }
  for (const rule of handlers.slice(index)) {
    report.skipped(rule, signal?.aborted ? 'cancelled' : 'stopped');
  }
  const decision: HookDecision = await decisions.finish();
  hookEvents.publish({
    eventId,
    sessionId: event.session_id,
    turnId: event.turn_id,
    event: name,
    ...report.finish(decision),
    duration: Date.now() - start,
    status: signal?.aborted ? 'cancelled' : budget.aborted ? 'timeout' : outcome(decision),
  });
  if (signal?.aborted && isPermission(name)) return { block: 'HOOK_CANCELLED' };
  return decision;
}
