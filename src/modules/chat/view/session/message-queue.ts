import { t as i18nT } from '../../../../core/protocol/i18n';
import { create } from 'zustand';
import type { ChatAskInput } from '../../../../core/protocol/agent';
import { matchChatImageTokens } from '../../../../core/protocol/chat-input';
import { errorMessage } from '../../../../core/protocol/contract';
import { showToast } from '../../../../ui/Toast';
import { onAgentEvent } from '../client';
import { releaseChatMedia } from '../reply/media';

export type PendingMessage = {
  id: string;
  input: ChatAskInput;
  draft: string | null;
  send: (input: ChatAskInput) => Promise<void>;
};

type Queue = { items: PendingMessage[]; ready: boolean };

export const useMessageQueues = create<Record<string, Queue>>(() => ({}));

function releaseMessage({ input }: PendingMessage) {
  releaseChatMedia([
    ...input.attachments,
    ...matchChatImageTokens(input.text).map((match) => match[2]!),
  ]);
}

export function forgetMessageQueue(sessionId: string) {
  const { [sessionId]: queue, ...rest } = useMessageQueues.getState();
  if (!queue) return;
  queue.items.forEach(releaseMessage);
  useMessageQueues.setState(rest, true);
}

export function enqueueMessage(
  sessionId: string,
  input: ChatAskInput,
  send: PendingMessage['send'],
) {
  const items = useMessageQueues.getState()[sessionId]?.items ?? [];
  const message = { id: crypto.randomUUID(), input, send, draft: null };
  useMessageQueues.setState({ [sessionId]: { items: [...items, message], ready: false } });
}

export function updateMessage(
  sessionId: string,
  message: PendingMessage,
  next: PendingMessage | null,
) {
  const queue = useMessageQueues.getState()[sessionId]!;
  if (!next) releaseMessage(message);
  const items = queue.items.flatMap((item) => (item.id === message.id ? (next ?? []) : item));
  useMessageQueues.setState({ [sessionId]: { ...queue, items } });
  if (queue.ready && items[0]?.draft === null) void sendQueuedMessage(sessionId, items[0]);
}

export async function sendQueuedMessage(sessionId: string, message: PendingMessage) {
  const queue = useMessageQueues.getState()[sessionId]!;
  const items = queue.items.filter((item) => item.id !== message.id);
  useMessageQueues.setState({ [sessionId]: { items, ready: false } });
  try {
    await message.send(message.input);
  } catch (cause) {
    const current = useMessageQueues.getState()[sessionId];
    if (current)
      useMessageQueues.setState({
        [sessionId]: { items: [message, ...current.items], ready: false },
      });
    showToast({
      variant: 'error',
      title: i18nT('chat.queued_message_delivery_failed'),
      description: errorMessage(cause),
    });
  }
}

onAgentEvent('run-event', ({ sessionId, status }) => {
  const queue = useMessageQueues.getState()[sessionId];
  const first = queue?.items[0];
  if (!first) return;
  if (status === 'completed' && first.draft === null) void sendQueuedMessage(sessionId, first);
  else useMessageQueues.setState({ [sessionId]: { ...queue, ready: status === 'completed' } });
});
