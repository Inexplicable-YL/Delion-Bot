import { isSteeringBoundary, steeringBoundaryId } from '../stream/stream-steering';
import type { WorkspaceChat } from '../../protocol/agent';
import { chatInputParts } from '../../protocol/chat-input';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const META_PREFIX = '<delion-meta>';
const META_SUFFIX = '</delion-meta>\n';

type UserMessageMeta = Omit<Partial<WorkspaceChat['messages'][number]>, 'attachments'> & {
  body?: string;
  bodyOffset?: number;
  inputId?: string;
  attachments?: { id?: string; name: string; path?: string }[];
};

export const encodeMeta = (meta: UserMessageMeta & { turnId: string }) =>
  `${META_PREFIX}${JSON.stringify(meta)}${META_SUFFIX}`;

export function splitMeta(text: string): { meta: UserMessageMeta; text: string; rest?: string } {
  if (!text.startsWith(META_PREFIX)) return { meta: {}, text };
  const end = text.indexOf(META_SUFFIX);
  if (end < 0) return { meta: {}, text };
  try {
    const meta = JSON.parse(text.slice(META_PREFIX.length, end)) as UserMessageMeta;
    return { meta, text: meta.body ?? '', rest: text.slice(end + META_SUFFIX.length) };
  } catch {
    return { meta: {}, text };
  }
}

export function modelMessageText(content: string): string {
  const { meta, text, rest } = splitMeta(content);
  if (rest === undefined) return content;
  if (!meta.tokens?.length) return rest;
  const instructions = chatInputParts(text, meta.tokens)
    .map((part) => {
      if (part.kind === 'text') return part.text;
      if (part.kind === 'skill') return `Use the ${part.name} skill.`;
      if (part.kind === 'site') return `网站「${part.name}」（siteId: ${part.id}）`;
      const provider = part.provider === 'composio' ? 'Composio' : 'Pipedream';
      return `Handle this request through the connected ${part.name} connector (${provider} toolset ${part.slug}). First list the tools available in that toolset, then call the appropriate operation.`;
    })
    .join('');
  if (
    meta.bodyOffset !== undefined &&
    meta.bodyOffset >= 0 &&
    rest.slice(meta.bodyOffset, meta.bodyOffset + text.length) === text
  )
    return (
      rest.slice(0, meta.bodyOffset) + instructions + rest.slice(meta.bodyOffset + text.length)
    );
  return rest.slice(0, rest.length - text.length) + instructions;
}

export function modelInputMessages(messages: readonly AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role === 'assistant' && isSteeringBoundary(message)) {
      const draft = message.diagnostics?.find(({ type }) => type === steeringBoundaryId)?.details
        ?.draft;
      const notice = draft
        ? 'The user may have seen part of the discarded draft. Its final excerpt was ' +
          JSON.stringify(draft)
        : 'No answer text was streamed.';
      return {
        ...message,
        responseId: undefined,
        diagnostics: undefined,
        content: [
          {
            type: 'text',
            text:
              '[New input interrupted this response. No tools from this response ran. ' +
              notice +
              ']',
          },
        ],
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
