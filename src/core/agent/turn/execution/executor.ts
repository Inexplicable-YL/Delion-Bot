import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { PENDING_IMAGE_COUNT } from '../../../capabilities/run-code';
import type { HookToolLifecycle } from '../../hooks/tool-lifecycle';
import { permissionChanged, type TurnCatalog } from '../assembly/catalog';
import type { ToolAdmission, ToolCall } from './admission';
import { UpdateGate } from './update-gate';
import { InvocationEvents, type InvocationDisposition } from './invocation-events';

type Execute = ToolDefinition['execute'];
type Result = Awaited<ReturnType<Execute>>;
type Context = Parameters<Execute>[4];
interface ToolEnvironment {
  admission: ToolAdmission;
  catalog: Pick<TurnCatalog, 'canBind'>;
  hooks?: Pick<HookToolLifecycle, 'execute'>;
  before?: (request: ToolCall) => Promise<string | undefined>;
  after?: (id: string) => Promise<void>;
  checkEdit: (name: string, input: Record<string, unknown>) => string | undefined;
  denied: (id: string) => void;
  audit?: (id: string, work: () => Promise<Result>) => Promise<Result>;
  executed?: (id: string, input: unknown) => void;
  pendingImages: () => number;
  sessionId?: string;
  turnId?: () => string | undefined;
}
function programContext(context: Context, environment: ToolEnvironment): Context {
  const tools = context.tools.filter(({ name }) => environment.catalog.canBind(name));
  return Object.create(context, {
    [PENDING_IMAGE_COUNT]: { value: environment.pendingImages },
    tools: { value: tools },
  });
}
function rejected(reason: string): Result {
  return { content: [{ type: 'text', text: reason }], details: undefined, isError: true };
}
export class TurnExecutor {
  constructor(private readonly environment: ToolEnvironment) {}
  wrap(tool: ToolDefinition): ToolDefinition {
    return { ...tool, execute: (...args) => this.invoke(tool, ...args) };
  }
  private async invoke(
    tool: ToolDefinition,
    ...[id, args, signal, onUpdate, context]: Parameters<Execute>
  ): Promise<Result> {
    const environment = this.environment;
    const lease = environment.admission.claim(id, tool.name, args, signal);
    if (!lease) {
      environment.denied(id);
      return permissionChanged();
    }
    const { call } = lease;
    const events = new InvocationEvents({
      sessionId: environment.sessionId,
      turnId: environment.turnId?.(),
      toolName: tool.name,
      toolCallId: id,
      parentToolCallId: call.parentToolCallId,
    });
    const updates = new UpdateGate(onUpdate, lease.current, events);
    let disposition: InvocationDisposition = 'threw';
    const revoked = () => {
      disposition = 'revoked';
      return permissionChanged();
    };
    const authorize = async (request: ToolCall) =>
      events.approval(async () => {
        lease.signal.throwIfAborted();
        const reason = await environment.before?.(request);
        lease.signal.throwIfAborted();
        return reason;
      });
    try {
      const reason = await authorize(call);
      if (reason) {
        disposition = 'blocked';
        environment.denied(id);
        return rejected(reason);
      }
      if (!lease.approved(call.input) || !lease.approved(args)) return revoked();
      const execute = async (): Promise<Result> => {
        signal?.throwIfAborted();
        if (!lease.approved(args)) return revoked();
        environment.executed?.(id, args);
        const prepared = tool.name === 'run_code' ? programContext(context, environment) : context;
        const update = updates.begin();
        events.begin();
        try {
          return await tool.execute(id, args, lease.signal, update, prepared);
        } finally {
          updates.invalidate();
          events.end();
        }
      };
      const recheck = async (updated: Record<string, unknown>) => {
        updates.invalidate();
        events.revision();
        const reason = environment.checkEdit(tool.name, updated);
        if (reason) return reason;
        return lease.rewrite(updated, async (request) => {
          await environment.after?.(id);
          lease.signal.throwIfAborted();
          return authorize(request);
        });
      };
      const invoke = () =>
        environment.hooks
          ? environment.hooks.execute(id, execute, recheck, (input) =>
              environment.executed?.(id, input),
            )
          : execute();
      const result = await (environment.audit ? environment.audit(id, invoke) : invoke());
      if (signal?.aborted && result.isError) {
        disposition = 'cancelled';
        return result;
      }
      signal?.throwIfAborted();
      if (lease.signal.aborted) return revoked();
      disposition = result.isError ? 'failed' : 'completed';
      return result;
    } catch (error) {
      if (signal?.aborted) disposition = 'cancelled';
      else if (lease.signal.aborted) return revoked();
      throw error;
    } finally {
      updates.close();

      lease.complete();
      events.finish(disposition);
    }
  }
}
