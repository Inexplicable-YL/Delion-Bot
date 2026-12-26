export function summarizeProviderPayload(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const body = value as Record<string, unknown>;
  const items = Array.isArray(body.messages) ? body.messages : body.input;
  const messages = Array.isArray(items) ? items : [];
  let emptyBlocks = 0;
  for (const item of messages) {
    const part = item?.content;
    if (part === '' || (Array.isArray(part) && !part.length)) emptyBlocks++;
  }
  return {
    bytes: Buffer.byteLength(JSON.stringify(value)),
    messages: messages.length,
    tools: Array.isArray(body.tools) ? body.tools.length : 0,
    emptyBlocks,
  };
}
