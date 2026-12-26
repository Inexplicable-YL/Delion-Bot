import { AsyncLocalStorage } from 'node:async_hooks';
import { relative } from 'node:path';
import { inspectCommand } from './command-condition';
import { hookPath } from './tool-input';
import { isDeepStrictEqual } from 'node:util';
import type { JsonValue } from '@earendil-works/pi-ai';
import { requestApproval, type Approval, type ApprovalRequest } from '../../ports';
import { recordPermission } from '../tools/tool-audit';
import { PermissionAudit } from './permission-audit';
import type { ValidateRewrite } from './rewrite';
import type { SessionHooks } from './runner';
import type { HookDecision, HookPayload } from './events';

type OrdinaryRequest = Extract<ApprovalRequest, { kind: 'command' | 'file' | 'tool' }>;
export interface ToolOperation {
  hooks: SessionHooks;
  reviewSignal: AbortSignal;
  turn?: string;
  id: string;
  parentId?: string;
  server?: string;
  origin?: HookPayload['tool_origin'];
  name: string;
  input: Record<string, unknown>;
  authorization?: HookDecision['authorization'];
  rewritten?: boolean;
  validate?: ValidateRewrite;
  promptId?: string;
}

const operations = new AsyncLocalStorage<ToolOperation>();

export async function withToolOperation<T>(operation: ToolOperation, execute: () => Promise<T>) {
  const attempt = new AbortController();
  const reviewSignal = AbortSignal.any([operation.reviewSignal, attempt.signal]);
  reviewSignal.throwIfAborted();
  try {
    return await operations.run({ ...operation, reviewSignal }, execute);
  } finally {
    attempt.abort();
  }
}

export class HookRewrite extends Error {
  constructor(readonly input: Record<string, JsonValue>) {
    super('HOOK_PERMISSION_REWRITE');
  }
}

function reviewable(request: OrdinaryRequest) {
  if (request.reason || !request.grant?.keys.length) return false;
  if (request.kind === 'command') {
    if (request.escalation || request.remote || request.projectScript) return false;
    const shell = request.shell === 'sh' ? 'bash' : request.shell;
    if (shell !== 'bash' && shell !== 'powershell' && shell !== 'cmd') return false;
    if (!inspectCommand('*', request.command, shell).entire) return false;
  }
  if (request.kind === 'file' && request.action === 'delete') return false;
  return true;
}

function sameOperation(
  request: OrdinaryRequest,
  call: ToolOperation | undefined,
  canRewrite: boolean,
) {
  if (!call) return request.kind !== 'tool';
  if (request.kind === 'tool') return canRewrite;
  if (request.kind === 'command') {
    return (
      ['command', 'bash', 'powershell'].includes(call.name) &&
      request.command.trim() === String(call.input.command).trim() &&
      !relative(request.cwd, call.hooks.cwd) &&
      request.background === (call.input.background === true)
    );
  }
  const path = call.input.path;
  return (
    call.name === request.action &&
    typeof path === 'string' &&
    !relative(hookPath(path, call.hooks.cwd), request.path)
  );
}

function permissionInput(request: OrdinaryRequest, call?: ToolOperation): HookPayload {
  const { signal: _signal, session: _session, grant, ...input } = request;
  const target =
    request.kind === 'command' ? 'bash' : request.kind === 'file' ? request.action : request.title;
  return {
    tool_name: call?.name ?? target,
    mcp_server: call?.server,
    tool_origin: call?.origin,
    tool_input: call?.input ?? input,
    tool_use_id: call?.id,
    parent_tool_use_id: call?.parentId,
    ...(call?.promptId && { prompt_id: call.promptId }),
    ...(request.kind === 'command' && {
      shell:
        request.shell === 'powershell'
          ? ('powershell' as const)
          : request.shell === 'cmd'
            ? ('cmd' as const)
            : ('bash' as const),
    }),
    permission_request: input,
    permission_suggestions: grant
      ? [{ label: grant.label, directory: grant.directory?.label }]
      : [],
  };
}

function deny(message: string): Approval {
  recordPermission('blocked');
  return { approved: false, reason: 'rejected', note: message };
}

export function approvalWindow(request: OrdinaryRequest, fallback: SessionHooks | undefined) {
  const call = operations.getStore();
  const active =
    call && (call.hooks.sessionId === request.session || call.hooks.parentId === request.session)
      ? call
      : undefined;
  const hooks = active?.hooks ?? fallback;
  const turn = hooks?.currentTurn;
  const prompt = hooks?.currentPrompt;
  const source = hooks?.signal;
  const links = [request.signal];
  if (source) links.push(source);
  if (active) links.push(active.reviewSignal);
  const signal = links.length === 1 ? request.signal : AbortSignal.any(links);
  const original = active && structuredClone(active.input);
  const current = () =>
    !signal.aborted &&
    (!hooks ||
      (hooks.signal === source && hooks.currentTurn === turn && hooks.currentPrompt === prompt)) &&
    (!active ||
      (active.turn === turn &&
        active.promptId === prompt &&
        isDeepStrictEqual(active.input, original)));
  const input = permissionInput(request, active);
  const policy = () => hooks?.permissionPolicy(input);
  const guard = (answer: Approval, manual = false): Approval => {
    if (!current()) return { approved: false, reason: 'cancelled' };
    if (!answer.approved) return answer;
    const live = policy();
    if (live === 'deny' || (!manual && live === 'ask')) return deny('HOOK_PERMISSION_DENIED');
    return answer;
  };
  return { operation: active, hooks, signal, current, input, policy, guard };
}
export async function hookApproval(
  request: OrdinaryRequest,
  fallback: SessionHooks | undefined,
  canRewrite: boolean,
  window = approvalWindow(request, fallback),
): Promise<Approval | undefined> {
  const { operation, hooks, signal, input, current: valid } = window;
  if (!valid()) return { approved: false, reason: 'cancelled' };
  if (!hooks) return;
  const audit = new PermissionAudit({
    sessionId: hooks.sessionId,
    turnId: hooks.currentTurn,
    toolUseId: operation?.id,
    kind: request.kind,
    preflight: operation?.authorization?.runId,
  });
  const policy = hooks.permissionPolicy(input);
  if (policy === 'deny') {
    audit.finish('rejected', 'policy');
    return deny('HOOK_PERMISSION_DENIED');
  }
  const verdict = await hooks.emit('PermissionRequest', input, signal, operation?.validate);
  audit.observe(verdict);
  if (!valid()) {
    audit.finish('cancelled', 'host');
    return { approved: false, reason: 'cancelled' };
  }
  if (verdict.block) {
    audit.finish('rejected', 'request');
    return deny(verdict.block);
  }
  const current = hooks.permissionPolicy(input);
  if (current === 'deny') {
    audit.finish('rejected', 'policy');
    return deny('HOOK_PERMISSION_DENIED');
  }
  if (verdict.input && !isDeepStrictEqual(operation?.input, verdict.input)) {
    if (
      !operation ||
      !canRewrite ||
      operation.rewritten ||
      !sameOperation(request, operation, canRewrite)
    ) {
      audit.finish('unavailable', 'host');
      return deny('HOOK_PERMISSION_REWRITE_UNAVAILABLE');
    }
    audit.finish('rewritten', 'request');
    throw new HookRewrite(verdict.input);
  }
  if (verdict.ask || policy === 'ask' || current === 'ask') {
    const reply = await requestApproval({
      ...request,
      signal,
      reason: verdict.ask ?? request.reason,
      grant: undefined,
    });
    const checked = window.guard(reply, true);
    audit.finish(
      !checked.approved && checked.reason === 'cancelled' ? 'cancelled' : 'review',
      verdict.ask ? 'request' : 'policy',
    );
    return checked;
  }
  if (!reviewable(request) || !sameOperation(request, operation, canRewrite)) {
    audit.finish('protected', 'host');
    return;
  }
  const source = hooks.permits(verdict.authorization)
    ? 'request'
    : hooks.permits(operation?.authorization)
      ? 'preflight'
      : policy === 'allow' && current === 'allow'
        ? 'policy'
        : undefined;
  if (!source) {
    audit.finish(
      verdict.authorization || operation?.authorization ? 'revoked' : 'unchanged',
      'host',
    );
    return;
  }
  if (!valid()) {
    audit.finish('cancelled', 'host');
    return { approved: false, reason: 'cancelled' };
  }
  if (source === 'request' && verdict.permissionChanges) {
    try {
      hooks.updatePermissions(verdict.permissionChanges);
    } catch (error) {
      audit.finish('unavailable', 'host');
      throw error;
    }
  }
  audit.finish('granted', source);
  recordPermission('grant');
  return { approved: true };
}
