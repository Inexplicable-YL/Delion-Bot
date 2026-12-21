import { t as i18nT } from '../../protocol/i18n';
import { isSteeringBoundary, steeringBoundaryId } from '../stream/stream-steering';
import type { WorkspaceChat } from '../../protocol/agent';
import { chatInputParts } from '../../protocol/chat-input';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const META_PREFIX = '<nisyro-meta>';
const META_SUFFIX = '</nisyro-meta>\n';

type UserMessageMeta = Omit<Partial<WorkspaceChat['messages'][number]>, 'attachments'> & {
  body?: string;
  bodyOffset?: number;
  inputId?: string;
  inputIds?: string[];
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
      if (part.kind === 'site')
        return i18nT('core.website_siteid', {
          value0: part.name,
          value1: part.id,
        });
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
