import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { prefixSnapshot, segmentStart } from './request-prefix';
import { runtimeSnapshot } from './runtime-context';

type Chain = {
  indices: number[];
  bytes: number;
};

export function consolidateUpdates(
  messages: AgentMessage[],
  inputLimit: number,
  rewrittenAt?: AgentMessage,
) {
  const limit = Math.min(24576, Math.max(2048, Math.floor(inputLimit / 2)));
  const chains = new Map<string, Chain>();
  const hidden = new Set<number>();
  const sections = new Set<string>();
  let output: AgentMessage[] | undefined;
  let rewrite = rewrittenAt ? messages.lastIndexOf(rewrittenAt) : -1;
  for (let index = segmentStart(messages); index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'custom' || message.display || typeof message.content !== 'string')
      continue;
    const type = message.customType;
    const snapshot = prefixSnapshot(message) ?? runtimeSnapshot(message, sections);
    if (!snapshot) {
      chains.delete(type);
      continue;
    }
    let chain = chains.get(type);
    if (!chain) {
      if (!snapshot.full) continue;
      chain = { indices: [], bytes: 0 };
      chains.set(type, chain);
    }
    chain.indices.push(index);
    chain.bytes += Buffer.byteLength(message.content);
    if (chain.indices.length === 1 || chain.bytes <= limit) continue;
    const content = snapshot.render();
    const bytes = Buffer.byteLength(content);
    if (chain.bytes - bytes < limit) continue;
    for (const earlier of chain.indices) if (earlier !== index) hidden.add(earlier);
    output ??= messages.slice();
    if (content !== message.content || !snapshot.full)
      output[index] = {
        ...message,
        content,
        details: { ...(message.details as object), full: true },
      };
    chain.bytes = bytes;
    chain.indices = [index];
    rewrite = Math.max(rewrite, index);
  }
  if (!output) return { messages, rewrittenAt };
  return {
    messages: output.filter((_, index) => !hidden.has(index)),
    rewrittenAt: output[rewrite],
  };
}
