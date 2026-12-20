import type { AgentSession, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

export const steeringBoundaryId = 'delion:steering-boundary';

export function isSteeringBoundary(message: AgentMessage) {
  return (
    message.role === 'assistant' &&
    message.responseId === steeringBoundaryId &&
    message.content.length === 0
  );
}

export function listenForSteering(session: AgentSession, interrupt: () => void) {
  let timer: NodeJS.Timeout | undefined;
  const refresh = () => {
    if (!session.getSteeringMessages().length) {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    if (timer || !session.isStreaming || session.isCompacting) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (session.isStreaming && !session.isCompacting && session.getSteeringMessages().length)
        interrupt();
    }, 1000);
  };
  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'queue_update') refresh();
  });
  refresh();
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

export function interruptibleTool(
  tool: ToolDefinition,
  getSession: () => AgentSession,
): ToolDefinition {
  if (!['command', 'run_code', 'task_output', 'task'].includes(tool.name)) return tool;
  return {
    ...tool,
    async execute(id, args, signal, onUpdate, context) {
      const session = getSession();
      const steering = new AbortController();
      const cancel = () => steering.abort();
      const release = listenForSteering(session, cancel);
      const combined = signal ? AbortSignal.any([signal, steering.signal]) : steering.signal;
      try {
        if (session.getSteeringMessages().length) cancel();
        combined.throwIfAborted();
        const result = await tool.execute(id, args, combined, onUpdate, context);
        if (!steering.signal.aborted || !result.isError) return result;
        return {
          ...result,
          details: {
            ...(typeof result.details === 'object' && result.details),
            errorCode: 'USER_STEERED',
          },
          content: [...result.content, { type: 'text', text: interruption }],
        };
      } catch (error) {
        if (!steering.signal.aborted || signal?.aborted) throw error;
        return {
          content: [{ type: 'text', text: interruption }],
          details: { errorCode: 'USER_STEERED' },
          isError: true,
        };
      } finally {
        release();
      }
    },
  };
}

const interruption =
  'New user input interrupted this call. Earlier changes may persist. Check current state before resuming. Background tasks may still be running.';
