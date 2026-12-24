const openingTag = '<system-reminder>';
const closingTag = '</system-reminder>';
const systemReminderTag = /<\s*\/?\s*system-reminder(?=[\s/>]|$)/iu;

export function escapeQuotedTags(text: string, names: readonly string[]) {
  const alternatives = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const pattern = new RegExp(`<(\\s*\\/?\\s*(?:${alternatives}))(?=[\\s/>]|$)`, 'giu');
  return text.replace(pattern, '<\\$1');
}

export function unwrapSystemReminder(text: string | undefined) {
  let value = text?.trim() ?? '';
  if (!value) return '';
  if (value.startsWith(openingTag)) value = value.slice(openingTag.length);
  if (value.endsWith(closingTag)) value = value.slice(0, -closingTag.length);
  return value.trim();
}

export function isCompleteSystemReminderBlock(content: string) {
  const value = content.trim();
  if (!value.startsWith(openingTag) || !value.endsWith(closingTag)) return false;
  const body = value.slice(openingTag.length, -closingTag.length).trim();
  return Boolean(body) && !systemReminderTag.test(body);
}

export function wrapSystemReminderBlocks(blocks: readonly string[]) {
  const content = blocks
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => escapeQuotedTags(block, ['system-reminder']))
    .join('\n\n');
  return content ? `${openingTag}\n${content}\n${closingTag}` : '';
}
