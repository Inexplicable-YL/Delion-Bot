import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { clampTimeout, deadline, timeoutOf, withDeadline } from './timeout';

export type TimedToolDefinition = ToolDefinition & {
  timeoutMs?: number;
  exposeTimeoutArgument?: boolean;
};

export function bindToolTimeout(tool: TimedToolDefinition): ToolDefinition {
  const { timeoutMs, exposeTimeoutArgument = false } = tool;
  if (timeoutMs === undefined) return tool;
  const { properties } = tool.parameters as unknown as { properties?: Record<string, unknown> };
  let timeoutParameter: string | undefined;
  if (exposeTimeoutArgument) {
    timeoutParameter = 'toolTimeout';
    while (properties && timeoutParameter in properties) timeoutParameter = `_${timeoutParameter}`;
  }
  return {
    ...tool,
    ...(timeoutParameter !== undefined && {
      parameters: {
        ...tool.parameters,
        properties: {
          ...properties,
          [timeoutParameter]: {
            type: 'number',
            exclusiveMinimum: 0,
            description: `Execution timeout in seconds, excluding user approval and questions; default ${timeoutMs / 1000}, capped at 600. This is a harness option and is not sent to the tool provider.`,
          },
        },
      } as ToolDefinition['parameters'],
    }),
    async execute(id, args, signal, onUpdate, context) {
      let input = args as Record<string, unknown>;
      let requested: number | undefined;
      if (timeoutParameter !== undefined) {
        const { [timeoutParameter]: value, ...rest } = input;
        requested = value as number | undefined;
        input = rest;
      }
      const budget =
        timeoutParameter === undefined
          ? timeoutMs
          : clampTimeout(requested, timeoutMs / 1000, 600) * 1000;
      using limit = deadline(signal, budget, 'TOOL_TIMEOUT');
      try {
        limit.signal.throwIfAborted();
        const result = await withDeadline(limit, () =>
          tool.execute(id, input, limit.signal, onUpdate, context),
        );
        if (!timeoutOf(limit.signal, 'TOOL_TIMEOUT')) return result;
      } catch (error) {
        if (!timeoutOf(limit.signal, 'TOOL_TIMEOUT')) throw error;
      }
      return {
        content: [{ type: 'text', text: `Error: tool call timed out after ${budget}ms` }],
        details: { error: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT', timeoutMs: budget } },
        isError: true,
      };
    },
  };
}
