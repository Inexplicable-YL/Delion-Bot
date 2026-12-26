import { at, field, list, text } from '../transcript/records';
export function includesInlineMedia(payload: unknown) {
  const messages = list(payload, 'messages');
  if (!messages || messages.length > 32768) return false;
  let remaining = 32768;
  function visit(content: readonly unknown[], inside: boolean): boolean {
    if (content.length > remaining) return false;
    remaining -= content.length;
    for (let i = 0; i < content.length; i++) {
      const block = at(content, i);
      switch (text(block, 'type')) {
        case 'image': {
          const source = field(block, 'source');
          if (text(source, 'type') === 'base64' && typeof field(source, 'data') === 'string')
            return true;
          break;
        }
        case 'tool_result': {
          if (inside) break;
          const nested = list(block, 'content');
          if (nested && visit(nested, true)) return true;
          break;
        }
      }
    }
    return false;
  }
  for (let index = 0; index < messages.length; index++) {
    const message = at(messages, index);
    if (text(message, 'role') !== 'user') continue;
    const content = list(message, 'content');
    if (content && visit(content, false)) return true;
  }
  return false;
}
