import type { AssistantMessageEvent } from '@earendil-works/pi-ai';
import { hostPorts } from '../../ports';
import type { ChatStreamEvent, WorkspaceChat } from '../../protocol/agent';
import { withoutToolImages } from './projection';

export interface ReplyStream {
  streamedAt: number;
  cursor?: {
    startedAt: number;
    timestamp: number;
    index: number;
    text: string;
    type: 'text' | 'reasoning';
  };
}

export function streamReply(
  state: ReplyStream,
  sessionId: string,
  activeTool: string | undefined,
  update: AssistantMessageEvent | undefined,
  snapshot: () => WorkspaceChat['messages'][number] | undefined,
): ChatStreamEvent | undefined {
  const delta =
    update?.type === 'text_delta' || update?.type === 'thinking_delta' ? update : undefined;
  const hidden = hostPorts().broadcaster.viewedSessions?.has(sessionId) === false;
  if (!delta || hidden) delete state.cursor;
  if (hidden || update?.type === 'toolcall_delta') return;
  const now = Date.now();
  if (now - state.streamedAt < 100) return;
  state.streamedAt = now;
  const cursor = state.cursor;
  const block = delta?.partial.content[delta.contentIndex];
  const text =
    block?.type === 'text' ? block.text : block?.type === 'thinking' ? block.thinking : undefined;
  if (
    cursor &&
    delta &&
    cursor.timestamp === delta.partial.timestamp &&
    cursor.index === delta.contentIndex &&
    text !== undefined &&
    cursor.type === (delta.type === 'text_delta' ? 'text' : 'reasoning') &&
    text.startsWith(cursor.text)
  ) {
    const offset = cursor.text.length;
    cursor.text = text;
    return {
      sessionId,
      activeTool,
      delta: {
        startedAt: cursor.startedAt,
        type: delta.type === 'text_delta' ? 'text' : 'reasoning',
        offset,
        text: text.slice(offset),
      },
    };
  }
  delete state.cursor;
  const message = snapshot();
  if (message?.role !== 'assistant') return;
  const last = message.parts?.at(-1);
  if (
    delta &&
    message.startedAt !== undefined &&
    text &&
    last &&
    last.type !== 'tools' &&
    last.text === text
  ) {
    state.cursor = {
      startedAt: message.startedAt,
      timestamp: delta.partial.timestamp,
      index: delta.contentIndex,
      text,
      type: delta.type === 'text_delta' ? 'text' : 'reasoning',
    };
  }
  return { sessionId, activeTool, message: withoutToolImages(message) };
}
