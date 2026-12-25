import type {
  SessionManager,
  ToolCallEventResult,
  ToolInfo,
  ToolResultEvent,
  ToolResultEventResult,
} from '@earendil-works/pi-coding-agent';
import { toolOrigin, resultPayload } from './tool-facts';
import { replaceArguments, rewriteValidator, type ValidateRewrite } from './rewrite';
import { requestApproval } from '../../ports';
import { combine, type HookDecision, type HookPayload } from './events';
import { HookRewrite, withToolOperation, type ToolOperation } from './permissions';
import { saveResultProjection } from './result-projection';
import type { SessionHooks } from './runner';

interface Call extends ToolOperation {
  reviewSignal: AbortSignal;
  started: number;
  context?: string;
  validate: ValidateRewrite;
  origin: ReturnType<typeof toolOrigin>;
}

interface ToolRequest {
  toolName: string;
  toolCallId: string;
  parentToolCallId?: string;
  input: Record<string, unknown>;
}

function payload(call: Call): HookPayload {
  return {
    tool_name: call.name,
    mcp_server: call.server,
    tool_origin: call.origin,
    tool_input: call.input,
    tool_use_id: call.id,
    parent_tool_use_id: call.parentId,
    prompt_id: call.promptId,
  };
}

async function confirm(call: Call, reason: string) {
  return requestApproval({
    kind: 'tool',
    session: call.hooks.parentId ?? call.hooks.sessionId,
    signal: call.reviewSignal,
    title: call.name,
    reason,
    fields: [{ label: call.name, value: JSON.stringify(call.input) }],
  });
}

async function preflight(call: Call): Promise<ToolCallEventResult | undefined> {
  const { hooks } = call;
  call.reviewSignal.throwIfAborted();
  const decision = await hooks.emit('PreToolUse', payload(call), call.reviewSignal, call.validate);
  call.reviewSignal.throwIfAborted();
  if (decision.block) return { block: true, reason: decision.block, terminate: decision.halt };
  hooks.signal.throwIfAborted();
  if (decision.input) {
    try {
      const update = await call.validate(decision.input);
      call.reviewSignal.throwIfAborted();
      replaceArguments(call.input, update);
    } catch {
      return { block: true, reason: 'PreToolUse returned invalid arguments for ' + call.name };
    }
  }
  if (decision.ask) {
    const reply = await confirm(call, decision.ask);
    call.reviewSignal.throwIfAborted();
    if (!reply.approved) return { block: true, reason: reply.note || decision.ask };
  }
  call.context = combine(call.context, decision.context);
  call.authorization = decision.authorization;
}

function resultPatch(
  event: ToolResultEvent,
  decision: HookDecision,
  context?: string,
): ToolResultEventResult | undefined {
  const extra = combine(context, decision.context);
  if (!extra && decision.result === undefined) return;
  const content = decision.result === undefined ? [...event.content] : [...decision.result];
  if (extra) content.push({ type: 'text', text: extra });
  return {
    content,
    ...(decision.result === undefined &&
      event.structuredContent !== undefined && { structuredContent: event.structuredContent }),
  };
}

export class HookToolLifecycle {
  private readonly calls = new Map<string, Call>();
  private readonly seen = new Set<string>();

  constructor(private readonly hooks: SessionHooks) {}

  reset() {
    this.calls.clear();
    this.seen.clear();
  }

  async before(
    request: ToolRequest,
    definition: () => ToolInfo | undefined,
    signal?: AbortSignal,
  ): Promise<ToolCallEventResult | undefined> {
    const { toolCallId: id, toolName: name, parentToolCallId: parentId, input } = request;
    if (this.seen.has(id)) return { block: true, reason: 'Duplicate tool call ID: ' + id };
    this.seen.add(id);
    const server = name.startsWith('mcp_') ? definition()?.namespace?.name : undefined;
    const parent = parentId ? this.calls.get(parentId) : undefined;
    const call: Call = {
      hooks: this.hooks,
      reviewSignal: signal ? AbortSignal.any([this.hooks.signal, signal]) : this.hooks.signal,
      id,
      parentId,
      name,
      input,
      validate: rewriteValidator({ name, id, parentId, server, definition }),
      server,
      origin: toolOrigin(name, server, parent),
      started: Date.now(),
      promptId: this.hooks.currentPrompt,
    };
    this.calls.set(id, call);
    return preflight(call);
  }

  async execute<T>(
    id: string,
    run: () => Promise<T>,
    recheck: (input: Record<string, unknown>) => Promise<string | undefined>,
  ) {
    const call = this.calls.get(id);
    if (!call) return run();
    try {
      return await withToolOperation(call, run);
    } catch (error) {
      if (!(error instanceof HookRewrite)) throw error;
      call.hooks.signal.throwIfAborted();
      call.rewritten = true;
      call.authorization = undefined;
      const replacement = await call.validate(error.input);
      call.reviewSignal.throwIfAborted();
      if (this.calls.get(id) !== call) throw new Error('Tool operation superseded.');
      replaceArguments(call.input, replacement);
      const blocked = await preflight(call);
      if (blocked?.block) throw new Error(blocked.reason);
      const reason = await recheck(call.input);
      if (reason) throw new Error(reason);
      call.hooks.signal.throwIfAborted();
      call.reviewSignal.throwIfAborted();
      if (this.calls.get(id) !== call) throw new Error('Tool operation superseded.');
      return withToolOperation(call, run);
    }
  }

  async after(event: ToolResultEvent, manager: Pick<SessionManager, 'appendCustomEntry'>) {
    const { toolCallId: id, toolName: name, parentToolCallId: parentId, input } = event;
    const call = this.calls.get(id);
    this.calls.delete(id);
    if (this.hooks.signal.aborted) return;
    const data: HookPayload = {
      tool_name: name,
      mcp_server: call?.server,
      tool_input: call?.input ?? input,
      tool_use_id: id,
      parent_tool_use_id: parentId,
      ...resultPayload(event, call?.origin),
      ...(call && { tool_duration_ms: Date.now() - call.started, prompt_id: call.promptId }),
    };
    const verdict = await this.hooks.emit(
      data.is_error ? 'PostToolUseFailure' : 'PostToolUse',
      data,
      this.hooks.signal,
    );
    if (parentId) return resultPatch(event, verdict, call?.context);
    const context = combine(call?.context, verdict.context);
    if (context || verdict.result !== undefined)
      saveResultProjection(manager, { id, name, context, result: verdict.result });
  }
}
