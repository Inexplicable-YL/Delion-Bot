import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ExecutionMode } from '../sandbox/mode';

const operations = new Map<string, Set<AbortController>>();

export function cancelPermissionOperations(owner: string) {
  const active = operations.get(owner);
  operations.delete(owner);
  for (const operation of active ?? []) operation.abort();
}

export function bindToolPermissions(
  tool: ToolDefinition,
  owner: string,
  mode: ExecutionMode,
  getMode: () => ExecutionMode,
): ToolDefinition {
  const changed = () => ({
    content: [
      {
        type: 'text' as const,
        text: 'Session permissions changed. Follow the latest permission update.',
      },
    ],
    details: { errorCode: 'PERMISSION_CHANGED' },
    isError: true,
  });
  return {
    ...tool,
    async execute(id, input, signal, onUpdate, context) {
      if (getMode() !== mode) return changed();
      const operation = new AbortController();
      const active = operations.get(owner) ?? new Set<AbortController>();
      operations.set(owner, active);
      active.add(operation);
      const cancellation = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
      try {
        cancellation.throwIfAborted();
        const result = await tool.execute(id, input, cancellation, onUpdate, context);
        return operation.signal.aborted ? changed() : result;
      } catch (error) {
        if (operation.signal.aborted) return changed();
        throw error;
      } finally {
        active.delete(operation);
        if (active.size === 0 && operations.get(owner) === active) operations.delete(owner);
      }
    },
  };
}
