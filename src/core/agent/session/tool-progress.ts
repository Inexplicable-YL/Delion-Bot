import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { AgentToolResult } from '../../protocol/agent';
import { visibleToolCall, toolOutput } from './projection';

type ToolEvent = Extract<
  AgentSessionEvent,
  { type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end' }
>;

export function recordToolProgress(
  steps: Map<string, AgentToolResult>,
  run: { tool?: string } | undefined,
  event: ToolEvent,
) {
  const id = event.toolCallId;
  if (event.type === 'tool_execution_start') {
    const call = visibleToolCall(event.toolName, event.args);
    steps.set(id, { id, ...call, startedAt: Date.now() });
    if (run) run.tool = call.name;
    return;
  }
  const step = steps.get(id);
  if (!step) return;
  if (event.type === 'tool_execution_update') {
    step.output = toolOutput(event.partialResult ?? {});
    return;
  }
  step.output = { ...toolOutput(event.result ?? {}), ...(event.isError ? { isError: true } : {}) };
  step.finishedAt = Date.now();
  if (!run || run.tool !== step.name) return;
  delete run.tool;
  for (const pending of steps.values())
    if (pending.finishedAt === undefined) run.tool = pending.name;
}
