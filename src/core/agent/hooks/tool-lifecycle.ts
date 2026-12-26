import { HookWindow } from '../turn/execution/results/hook-window';
import type {
  SessionManager,
  ToolCallEventResult,
  ToolInfo,
  ToolResultEvent,
  ToolResultEventResult,
} from '@earendil-works/pi-coding-agent';
import { toolOrigin, resultPayload } from './tool-facts';
import {
  replaceArguments,
  rewriteValidator,
  type HookArguments,
  type ValidateRewrite,
} from './rewrite';
import { requestApproval } from '../../ports';
import { combine, type HookDecision, type HookPayload } from './events';
import { HookRewrite, withToolOperation, type ToolOperation } from './permissions';
import { saveResultProjection } from './result-projection';
import type { SessionHooks } from './runner';

interface Call extends ToolOperation {
  closeReview: () => void;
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

async function preflight(
  call: Call,
  sync?: (input: Record<string, unknown>) => void,
): Promise<ToolCallEventResult | undefined> {
  const { hooks } = call;
  call.reviewSignal.throwIfAborted();
  const decision = await hooks.emit('PreToolUse', payload(call), call.reviewSignal, call.validate);
  call.reviewSignal.throwIfAborted();
  if (decision.block) return { block: true, reason: decision.block, terminate: decision.halt };
  hooks.signal.throwIfAborted();
  if (decision.input) {
    let update: HookArguments;
    try {
      update = await call.validate(decision.input);
      call.reviewSignal.throwIfAborted();
    } catch {
      return { block: true, reason: 'PreToolUse returned invalid arguments for ' + call.name };
    }
    replaceArguments(call.input, update);
    sync?.(call.input);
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
  private readonly lifetime = new HookWindow(() => ({
    session: this.hooks.sessionId,
    turn: this.hooks.currentTurn,
  }));
  private readonly calls = new Map<string, Call>();
  private readonly seen = new Set<string>();

  constructor(private readonly hooks: SessionHooks) {}

  reset() {
    this.lifetime.reset();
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
    const review = this.lifetime.review(this.hooks.signal, signal);
    const call: Call = {
      hooks: this.hooks,
      reviewSignal: review.signal,
      closeReview: review.close,
      turn: this.hooks.currentTurn,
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
    try {
      const verdict = await preflight(call);
      if (!review.live() || this.calls.get(id) !== call) {
        if (this.calls.get(id) === call) this.calls.delete(id);
        return { block: true, reason: 'Tool operation superseded.' };
      }
      if (verdict?.block) this.calls.delete(id);
      return verdict;
    } catch (cause) {
      if (this.calls.get(id) === call) this.calls.delete(id);
      throw cause;
    } finally {
      if (this.calls.get(id) !== call) review.close();
    }
  }

  async execute<T>(
    id: string,
    run: () => Promise<T>,
    recheck: (input: Record<string, unknown>) => Promise<string | undefined>,
    sync?: (input: Record<string, unknown>) => void,
  ) {
    const call = this.calls.get(id);
    if (!call) return run();
    call.reviewSignal.throwIfAborted();
    try {
      return await withToolOperation(call, run);
    } catch (error) {
      if (!(error instanceof HookRewrite)) throw error;
      call.reviewSignal.throwIfAborted();
      call.rewritten = true;
      call.authorization = undefined;
      const replacement = await call.validate(error.input);
      call.reviewSignal.throwIfAborted();
      if (this.calls.get(id) !== call) throw new Error('Tool operation superseded.');
      replaceArguments(call.input, replacement);
      sync?.(call.input);
      const blocked = await preflight(call, sync);
      if (blocked?.block) throw new Error(blocked.reason);
      call.reviewSignal.throwIfAborted();
      const reason = await recheck(call.input);
      if (reason) throw new Error(reason);
      call.hooks.signal.throwIfAborted();
      call.reviewSignal.throwIfAborted();
      if (this.calls.get(id) !== call) throw new Error('Tool operation superseded.');
      return await withToolOperation(call, run);
    } finally {
      call.closeReview();
    }
  }

  abandon(id: string) {
    const call = this.calls.get(id);
    if (!call) return;
    this.calls.delete(id);
    call.closeReview();
  }
  async after(
    event: ToolResultEvent,
    manager: Pick<SessionManager, 'appendCustomEntry'>,
    owner?: AbortSignal,
  ) {
    const { toolCallId: id, toolName: name, parentToolCallId: parentId, input } = event;
    const call = this.calls.get(id);
    if (call && (call.name !== name || call.parentId !== parentId)) return;
    this.calls.delete(id);
    call?.closeReview();
    const post = this.lifetime.open(this.hooks.signal, owner);
    try {
      if (!post.live()) return;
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
        post.signal,
      );
      if (!post.live()) return;
      if (parentId) return resultPatch(event, verdict, call?.context);
      const context = combine(call?.context, verdict.context);
      if (context || verdict.result !== undefined)
        saveResultProjection(manager, { id, name, context, result: verdict.result });
    } finally {
      post.close();
    }
  }
}
