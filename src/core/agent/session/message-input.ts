import {
  decodeEnvelope as splitMeta,
  encodeEnvelope as encodeMeta,
} from '../turn/assembly/input/envelope';
import { expandNativeTokens } from '../turn/assembly/input/native-tokens';
export { splitMeta, encodeMeta };
import { isSteeringBoundary, steeringBoundaryId } from '../stream/stream-steering';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

export function modelMessageText(content: string) {
  const { meta, text, rest } = splitMeta(content);
  if (rest === undefined) return content;
  if (!meta.tokens?.length) return rest;
  return expandNativeTokens(rest, text, meta.tokens, meta.bodyOffset);
}
export function modelInputMessages(messages: readonly AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role === 'assistant' && isSteeringBoundary(message)) {
      const details = message.diagnostics?.find(({ type }) => type === steeringBoundaryId)?.details;
      const notice = [
        'New user input interrupted this response. None of its tool calls ran. Earlier tool results still apply.',
        details?.delivered
          ? 'Part of this draft was sent to the chat. The user may have seen it.'
          : 'Do not assume the user saw the draft.',
        details?.scheduled && 'The interrupted turn was a scheduled task.',
        details?.receivedTask && 'Check for outstanding background task results to report.',
        details?.goal && 'The interrupted work was part of an active goal.',
        'Follow the new user input. Treat the unfinished draft only as context.',
        details?.draft && JSON.stringify(details.draft),
      ]
        .filter(Boolean)
        .join('\n');
      return {
        ...message,
        responseId: undefined,
        diagnostics: undefined,
        content: [{ type: 'text', text: notice }],
      };
    }
    return message.role === 'user'
      ? {
          ...message,
          content:
            typeof message.content === 'string'
              ? modelMessageText(message.content)
              : message.content.map((block) =>
                  block.type === 'text' ? { ...block, text: modelMessageText(block.text) } : block,
                ),
        }
      : message;
  });
}
