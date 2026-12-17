import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { splitMeta } from './message-input';
import { requirePiSync } from './store';

export function compactionWindow(model: { contextWindow: number; maxTokens: number }) {
  const reserve = Math.max(16_384, model.maxTokens);
  return model.contextWindow - Math.min(reserve, Math.floor(model.contextWindow / 2));
}

export function hasCompactionProgress(
  branch: SessionEntry[],
  window: number,
  estimate: (message: AgentMessage) => number,
) {
  const previous = branch.findLastIndex((entry) => entry.type === 'compaction');
  if (previous < 0) return true;
  const { sessionEntryToContextMessages } = requirePiSync();
  let needed = Math.min(8192, Math.ceil(window / 2));
  for (let i = branch.length - 1; i > previous; i--) {
    for (const message of sessionEntryToContextMessages(branch[i]!)) {
      needed -= estimate(message);
      if (needed <= 0) return true;
    }
  }
  return false;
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

const trimmableTools = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'command',
  'web_fetch',
  'run_code',
  'delion',
  'read_skill',
]);

const trimmable = (name: string) => trimmableTools.has(name) || name.startsWith('mcp_');

export function trimOlderResults(messages: AgentMessage[], window: number) {
  const limit = Math.max(1024, Math.min(8192, Math.floor(window / 8)));
  const boundary = Math.floor(messages.length / 8) * 8 - 8;
  return messages.map((message, index) => {
    if (message.role !== 'toolResult' || index >= boundary || message.isError) return message;
    if (!trimmable(message.toolName)) return message;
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
