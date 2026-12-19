import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { resultRef } from '../result-ref';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const continuation = z.union([
  z.object({ offset: z.number().int().positive() }),
  z.object({ byteOffset: z.number().int().nonnegative() }),
]);

const details = z.object({
  next: continuation.optional(),
  truncated: z.boolean().optional(),
});

export type ReadPage = {
  path: string;
  unit: 'line' | 'byte';
  start: number;
  end: number;
  ref: string;
  text: string;
  footer: string;
};

export function continuationNotice(next: z.infer<typeof continuation>) {
  return '\n\n[Pass ' + JSON.stringify(next) + ' with the same path to continue reading.]';
}

function lines(text: string) {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') count++;
  if (text && !text.endsWith('\n')) count++;
  return count;
}

export function readPage(message: Result, args: Record<string, unknown>) {
  if (message.toolName !== 'read' || message.isError || message.content.length !== 1) return;
  const block = message.content[0];
  if (block?.type !== 'text') return;
  const { path, offset, byteOffset, inspect } = args;
  if (inspect || typeof path !== 'string') return;
  const metadata = details.safeParse(message.details ?? {});
  if (!metadata.success) return;
  const { next, truncated } = metadata.data;
  if (truncated && !next) return;
  const footer = next ? continuationNotice(next) : '';
  if (!block.text.endsWith(footer)) return;
  const text = footer ? block.text.slice(0, -footer.length) : block.text;
  const start = byteOffset ?? offset ?? 1;
  if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) return;
  const address = { path, start, text, ref: resultRef(message), footer };
  if (byteOffset !== undefined) {
    const end = start + Buffer.byteLength(text);
    if (next && (!('byteOffset' in next) || next.byteOffset !== end)) return;
    return { ...address, unit: 'byte' as const, end };
  }
  if (start < 1) return;
  const end = start + lines(text);
  if (next && (!('offset' in next) || next.offset !== end)) return;
  return { ...address, unit: 'line' as const, end };
}
