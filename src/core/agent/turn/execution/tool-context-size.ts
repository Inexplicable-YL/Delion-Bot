import type { Message } from '@earendil-works/pi-ai';
export function measureToolContext(messages: Message[]) {
  const byTool = new Map<string, number>();
  let argumentBytes = 0,
    resultBytes = 0,
    itemCount = 0;
  let largest: { bytes: number } | undefined;
  function size(key: string, content: unknown) {
    let bytes = 0;
    try {
      bytes = Buffer.byteLength(JSON.stringify(content));
    } catch {
      return 0;
    }
    byTool.set(key, (byTool.get(key) ?? 0) + bytes);
    itemCount++;
    if (!largest || bytes > largest.bytes) largest = { bytes };
    return bytes;
  }
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content)
        if (block.type === 'toolCall') argumentBytes += size(block.name, block.arguments);
    } else if (message.role === 'toolResult')
      resultBytes += size(message.toolName, message.content);
  }
  return { argumentBytes, resultBytes, itemCount, largest, byTool };
}
