import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { splitMeta } from './message-input';

export function compactionWindow(model: { contextWindow: number; maxTokens: number }) {
  const reserve = Math.max(16_384, model.maxTokens);
  return model.contextWindow - Math.min(reserve, Math.floor(model.contextWindow / 2));
}

export function checkpoint(messages: AgentMessage[]) {
  const segments: string[][] = [];
  for (const message of messages) {
    if (message.role === 'user' || !segments.length) segments.push([]);
    const section = segments.at(-1)!;
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content.find((block) => block.type === 'text')?.text;
      const meta = text && splitMeta(text).meta;
      if (meta)
        for (const image of meta.images ?? []) section.push('image ' + image.name.slice(0, 256));
    }
    if (message.role === 'assistant') {
      for (const call of message.content)
        if (
          call.type === 'toolCall' &&
          ['write', 'edit', 'read'].includes(call.name) &&
          typeof call.arguments.path === 'string'
        )
          section.push(call.name + ' ' + call.arguments.path.slice(0, 256));
    }
    if (message.role === 'toolResult') {
      for (const call of message.nestedCalls?.calls ?? [])
        if (call.status === 'ok' && typeof call.arguments?.path === 'string')
          section.push(call.name + ' ' + call.arguments.path.slice(0, 256));
      if (['task', 'task_output', 'task_list'].includes(message.toolName))
        section.push(
          message.toolName +
            ' ' +
            message.content
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join(' ')
              .slice(0, 400),
        );
    }
    if (
      (message.role === 'toolResult' || message.role === 'user') &&
      Array.isArray(message.content)
    ) {
      const images = message.content.filter((block) => block.type === 'image');
      if (images.length)
        section.push(message.role + ' images: ' + images.map((image) => image.mimeType).join(', '));
    }
  }
  return segments
    .filter((section) => section.length)
    .slice(-6)
    .map((section) => [...new Set(section)].slice(-8).join(' | '))
    .join('\n')
    .slice(-3000);
}

export function trimOlderResults(messages: AgentMessage[], window: number) {
  const limit = Math.max(1024, Math.min(8192, Math.floor(window / 8)));
  return messages.map((message, index) => {
    if (message.role !== 'toolResult' || index >= messages.length - 8 || message.isError)
      return message;
    if (
      !['read', 'grep', 'find', 'ls', 'command', 'web_fetch', 'run_code'].includes(message.toolName)
    )
      return message;
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === 'text' && block.text.length > limit
          ? {
              ...block,
              text:
                block.text.slice(0, limit / 2) +
                '\n[Older output shortened. Read the source again if needed.]\n' +
                block.text.slice(-limit / 2),
            }
          : block,
      ),
    };
  });
}
