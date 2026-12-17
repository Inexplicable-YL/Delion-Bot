import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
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
