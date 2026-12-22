import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { hostPorts } from '../../ports';
import {
  availableHookActions,
  hookRunSchema,
  hookSettingsSchema,
  matchesHook,
  type HookEvent,
  type HookRule,
  type HookRun,
  type HookSettings,
} from '../../protocol/hook-preferences';
import { executeHook } from './command';

function read(key: string) {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function hookSettings(): HookSettings {
  const raw = read('agent-hooks');
  return raw ? hookSettingsSchema.parse(JSON.parse(raw)) : { enabled: true, rules: [] };
}

export function hookHistory(): HookRun[] {
  const raw = read('agent-hook-history');
  return raw ? hookRunSchema.array().parse(JSON.parse(raw)) : [];
}

function record(run: HookRun) {
  const history = [run, ...hookHistory().slice(0, 79)];
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run('agent-hook-history', JSON.stringify(history));
}

const verdict = z.enum(['allow', 'deny', 'ask', 'defer', 'block', 'approve']);
const fields = z.object({
  additionalContext: z.string().optional(),
  updatedInput: z.record(z.string(), z.json()).optional(),
  updatedResult: z.unknown().optional(),
  permissionDecision: verdict.optional(),
  permissionDecisionReason: z.string().optional(),
  decision: z
    .union([verdict, z.object({ behavior: verdict, message: z.string().optional() })])
    .optional(),
});
const outputSchema = fields.extend({
  systemMessage: z.string().optional(),
  reason: z.string().optional(),
  continue: z.boolean().optional(),
  stopReason: z.string().optional(),
  continuePrompt: z.string().optional(),
  hookSpecificOutput: fields.extend({ hookEventName: z.string().optional() }).optional(),
});

interface Decision {
  halt?: boolean;
  block?: string;
  ask?: string;
  context?: string;
  input?: z.output<typeof fields>['updatedInput'];
  result?: string;
  notice?: string;
  followUp?: string;
}

async function evaluate(
  rule: HookRule,
  cwd: string,
  payload: object,
  signal?: AbortSignal,
): Promise<Decision> {
  const { event, action, value } = rule;
  if (action === 'notice') return { notice: value };
  if (action === 'block') return { block: value };
  if (action === 'ask') return { ask: value };
  if (action === 'context') return { context: value };
  const input = JSON.stringify(payload);
  if (input.length > 2_000_000) throw new Error('HOOK_INPUT_LIMIT');
  const { code, stdout, stderr } = await executeHook(rule, cwd, input, signal);
  if (code === 2) return { block: stderr || rule.name };
  if (code !== 0) throw new Error(`EXIT_${code}`);
  if (!stdout) return {};
  if (!stdout.startsWith('{'))
    return ['SessionStart', 'UserPromptSubmit', 'SubagentStart'].includes(event)
      ? { context: stdout }
      : { notice: stdout };
  const output = outputSchema.parse(JSON.parse(stdout));
  const specific = output.hookSpecificOutput ?? output;
  if (output.hookSpecificOutput?.hookEventName && output.hookSpecificOutput.hookEventName !== event)
    throw new Error('HOOK_INVALID_OUTPUT');
  const decision = specific.permissionDecision ?? specific.decision ?? output.decision;
  const behavior = typeof decision === 'object' ? decision.behavior : decision;
  const reason =
    output.stopReason ||
    specific.permissionDecisionReason ||
    (typeof decision === 'object' && decision.message) ||
    output.reason ||
    rule.name;
  if (output.continue === false) return { halt: true, block: reason, notice: output.systemMessage };
  const result = specific.updatedResult;
  return {
    block: behavior === 'block' || behavior === 'deny' ? reason : undefined,
    ask: behavior === 'ask' ? reason : undefined,
    context: specific.additionalContext,
    input: specific.updatedInput,
    result: typeof result === 'string' ? result : JSON.stringify(result),
    notice: output.systemMessage,
    followUp: output.continuePrompt,
  };
}

export interface HookPayload {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  tool_response?: unknown;
  prompt?: string;
  source?: string;
  trigger?: string;
  error?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  summary?: string;
  status?: string;
}

export class SessionHooks {
  private started = false;
  private pendingContext = '';
  private controller = new AbortController();
  private turnId?: string;
  private raw?: string;
  private settings?: HookSettings;

  constructor(
    readonly sessionId: string,
    readonly cwd: string,
    readonly parentId: string | null,
    readonly projectId: string | null,
    private readonly metadata: () => object,
  ) {}

  get signal() {
    return this.controller.signal;
  }

  cancel() {
    this.controller.abort();
  }

  private appliesToSession(rule: HookRule) {
    if (!rule.enabled || (rule.directory && relative(rule.directory, this.cwd))) return false;
    if (rule.scope === 'chat') return this.projectId === null;
    if (rule.scope === 'project') return this.projectId === rule.projectId;
    return true;
  }

  handlesInput() {
    const settings = hookSettings();
    return (
      settings.enabled &&
      settings.rules.some(
        (rule) =>
          (rule.event === 'UserPromptSubmit' || rule.event === 'SessionStart') &&
          this.appliesToSession(rule),
      )
    );
  }

  async begin(turnId: string, resumed: boolean) {
    if (this.turnId === turnId && !this.signal.aborted) return;
    this.controller = new AbortController();
    this.turnId = turnId;
    if (this.started) return;
    this.started = true;
    await this.emit('SessionStart', { source: resumed ? 'resume' : 'startup' }, this.signal);
  }

  async submit(prompt: string, source: string) {
    const decision = await this.emit(
      source === 'subagent' ? 'SubagentStart' : 'UserPromptSubmit',
      { prompt, source },
      this.signal,
    );
    this.signal.throwIfAborted();
    if (decision.block) throw new Error(decision.block);
    return decision.context ? `\n\n<hook_context>\n${decision.context}\n</hook_context>` : '';
  }

  end() {
    this.cancel();
    if (!this.started) return;
    this.started = false;
    return this.emit('SessionEnd', { source: 'close' });
  }

  takeContext() {
    const context = this.pendingContext;
    this.pendingContext = '';
    return context;
  }

  async emit(event: HookEvent, data: HookPayload = {}, signal?: AbortSignal): Promise<Decision> {
    const raw = read('agent-hooks');
    if (!raw) return {};
    if (raw !== this.raw) {
      this.settings = hookSettingsSchema.parse(JSON.parse(raw));
      this.raw = raw;
    }
    if (!this.settings?.enabled) return {};
    const target = data.tool_name ?? data.trigger ?? data.source ?? data.status ?? event;
    const actions = availableHookActions(event);
    const merged: Decision = {};
    const context: string[] = [];
    for (const rule of this.settings.rules) {
      if (rule.event !== event || !this.appliesToSession(rule)) continue;
      const args = merged.input ?? data.tool_input;
      const subject =
        args?.command ??
        args?.path ??
        args?.file_path ??
        data.prompt ??
        data.error ??
        data.last_assistant_message ??
        data.summary ??
        (args ? JSON.stringify(args) : target);
      if (
        !matchesHook(rule, target, typeof subject === 'string' ? subject : JSON.stringify(subject))
      )
        continue;
      const at = Date.now();
      const run: HookRun = {
        event,
        at,
        name: rule.name,
        sessionId: this.sessionId,
        status: 'ok',
        message: '',
        duration: 0,
      };
      try {
        const decision = await evaluate(
          rule,
          this.cwd,
          {
            ...this.metadata(),
            hook_event_name: event,
            session_id: this.sessionId,
            parent_session_id: this.parentId,
            project_id: this.projectId,
            turn_id: this.turnId,
            cwd: this.cwd,
            ...data,
            tool_input: args,
          },
          signal,
        );
        if (decision.notice) {
          run.message = stripVTControlCharacters(decision.notice).slice(0, 1024);
          hostPorts().notifier.show(rule.name, run.message);
        }
        if (decision.context && actions.includes('context')) context.push(decision.context);
        if (event === 'PreToolUse' && decision.input) merged.input = decision.input;
        if (event === 'PostToolUse' && decision.result !== undefined)
          merged.result = decision.result;
        if (decision.halt) {
          merged.halt = true;
          delete merged.followUp;
        } else if (event === 'Stop' || event === 'SubagentStop')
          merged.followUp ??= decision.followUp || decision.block;
        if (decision.ask && actions.includes('ask')) {
          merged.ask ??= decision.ask;
          run.status = 'ask';
        }
        if (decision.block && actions.includes('block')) {
          merged.block = decision.block.slice(0, 8192);
          run.status = 'blocked';
        }
      } catch (error) {
        const code =
          error instanceof Error && /^[A-Z_0-9]+$/.test(error.message)
            ? error.message
            : 'HOOK_INVALID_OUTPUT';
        run.message = code;
        run.status = signal?.aborted ? 'cancelled' : code === 'HOOK_TIMEOUT' ? 'timeout' : 'error';
        if (actions.includes('block') && (rule.onError === 'block' || signal?.aborted))
          merged.block = `${rule.name}: ${code}`;
      }
      run.duration = Date.now() - at;
      record(run);
      if (merged.halt || merged.block || signal?.aborted) break;
    }
    if (context.length && !merged.block) {
      const text = context.join('\n').slice(0, 16384);
      if (event === 'SessionStart' || event === 'PostCompact')
        this.pendingContext = [this.pendingContext, text]
          .filter(Boolean)
          .join('\n')
          .slice(0, 16384);
      else merged.context = text;
    }
    return merged;
  }
}
