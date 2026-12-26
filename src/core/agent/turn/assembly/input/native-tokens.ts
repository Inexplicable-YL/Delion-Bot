import {
  chatTokenPositionSchema,
  CHAT_TOKEN_CHARACTER,
  type ChatTokenPosition,
} from '../../../../protocol/chat-input';
import { t } from '../../../../protocol/i18n';
const limit = 1024;
function safeName(name: string) {
  return !/\p{Cc}/u.test(name) && name.trim().length > 0;
}
export function readTokens(value: unknown, text: string): ChatTokenPosition[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > limit) return;
  const tokens: ChatTokenPosition[] = [];
  let previous = -1;
  for (const item of value) {
    const checked = chatTokenPositionSchema.safeParse(item);
    if (!checked.success) return;
    const { at, token } = checked.data;
    if (at <= previous || text[at] !== CHAT_TOKEN_CHARACTER || !safeName(token.name)) return;
    if (token.kind === 'connector' && !safeName(token.slug)) return;
    if (token.kind === 'site' && !safeName(token.id)) return;
    previous = at;
    tokens.push(checked.data);
  }
  return tokens;
}
function render({ token }: ChatTokenPosition) {
  switch (token.kind) {
    case 'skill':
      return 'Use the ' + token.name + ' skill.';
    case 'site':
      return t('core.website_siteid', { value0: token.name, value1: token.id });
    case 'connector': {
      const provider = token.provider === 'composio' ? 'Composio' : 'Pipedream';
      return (
        'Handle this request through the connected ' +
        token.name +
        ' connector (' +
        provider +
        ' toolset ' +
        token.slug +
        '). First list the tools available in that toolset, then call the appropriate operation.'
      );
    }
  }
}
export function locateBody(rest: string, body: string, offset: number | undefined) {
  if (!body || body.length > rest.length) return;
  if (offset !== undefined) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !rest.startsWith(body, offset)) return;
    return offset;
  }
  if (rest.endsWith(body)) return rest.length - body.length;
  const position = rest.lastIndexOf(body);
  if (position < 0) return;
  const suffix = rest.slice(position + body.length);
  if (suffix.startsWith('\n\n<hook_context>\n') && suffix.endsWith('\n</hook_context>'))
    return position;
}
export function expandNativeTokens(
  rest: string,
  body: string,
  tokens: readonly ChatTokenPosition[],
  offset?: number,
) {
  const start = locateBody(rest, body, offset);
  if (start === undefined) return rest;
  const parts = [rest.slice(0, start)];
  let cursor = 0;
  for (const position of tokens) {
    if (position.at < cursor || body[position.at] !== CHAT_TOKEN_CHARACTER) return rest;
    parts.push(body.slice(cursor, position.at), render(position));
    cursor = position.at + 1;
  }
  parts.push(body.slice(cursor), rest.slice(start + body.length));
  return parts.join('');
}
