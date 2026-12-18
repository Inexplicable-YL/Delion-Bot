import type { AgentSession } from '@earendil-works/pi-coding-agent';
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
  const unsubscribe = session.subscribe((event) => {
    if (event.type !== 'queue_update') return;
    if (!event.steering.length) {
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
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}
