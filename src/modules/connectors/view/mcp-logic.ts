import { t as i18nT } from '../../../core/protocol/i18n';
import type {
  McpAuth,
  McpConnectionStatus,
  McpServerInput,
  McpServerPatch,
  McpTransportConfig,
} from '../../../core/protocol/capabilities';

function parseArgsText(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function parseEnvText(text: string): {
  pairs: Record<string, string>;
  error: string | null;
} {
  const pairs: Record<string, string> = {};
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (!line) continue;
    const at = line.indexOf('=');
    const key = at < 0 ? '' : line.slice(0, at).trim();
    if (!key)
      return {
        pairs,
        error: i18nT('connectors.environment_variable_line_should', { value0: index + 1 }),
      };
    pairs[key] = line.slice(at + 1).trim();
  }
  return { pairs, error: null };
}

export interface McpFormInput {
  transport: McpTransportConfig['transport'];
  name: string;
  command: string;
  argsText: string;
  envText: string;
  url: string;
  auth: McpAuth;
  headers: readonly { name: string; value: string }[];
}

export type McpFormParsed = { ok: true; value: McpServerInput } | { ok: false; error: string };

export function parseMcpForm(
  input: McpFormInput,
  options: { isEdit: boolean; hasSavedToken?: boolean },
): McpFormParsed {
  const name = input.name.trim();
  if (!name) return { ok: false, error: i18nT('connectors.name_cannot_be_empty') };
  if (/\s/.test(name)) return { ok: false, error: i18nT('connectors.name_cannot_contain_spaces') };
  if (input.transport !== 'stdio') {
    const url = input.url.trim();
    if (!url && !options.isEdit)
      return { ok: false, error: i18nT('connectors.address_cannot_be_empty') };
    if (url && !/^https?:$/.test(URL.parse(url)?.protocol ?? ''))
      return {
        ok: false,
        error: i18nT('connectors.the_address_needs_to'),
      };
    const headers = input.headers
      .map(({ name, value }) => [name.trim(), value.trim()] as const)
      .filter(([name, value]) => name || value);
    if (headers.some(([name]) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name))) {
      return {
        ok: false,
        error: i18nT('connectors.please_fill_in_a'),
      };
    }
    if (
      input.auth.type !== 'none' &&
      headers.some(([key]) => key.toLowerCase() === 'authorization')
    )
      return { ok: false, error: i18nT('connectors.auth_header_conflict') };
    let auth: McpAuth | undefined = input.auth;
    if (auth.type === 'bearer') {
      const token = auth.token.trim().replace(/^Bearer\s+/i, '');
      if ((!token && !options.hasSavedToken) || /\s/.test(token))
        return { ok: false, error: i18nT('connectors.invalid_bearer') };
      auth = token ? { type: 'bearer', token } : undefined;
    } else if (auth.type === 'oauth') {
      const clientId = auth.clientId?.trim();
      const scope = auth.scope?.trim().replace(/\s+/g, ' ');
      auth = { type: 'oauth', ...(clientId && { clientId }), ...(scope && { scope }) };
    }
    return {
      ok: true,
      value: { transport: input.transport, name, url, headers: Object.fromEntries(headers), auth },
    };
  }
  const command = input.command.trim();
  if (!command && !options.isEdit)
    return { ok: false, error: i18nT('connectors.command_cannot_be_empty') };
  const { pairs, error } = parseEnvText(input.envText);
  if (error) return { ok: false, error };
  return {
    ok: true,
    value: { transport: 'stdio', name, command, args: parseArgsText(input.argsText), env: pairs },
  };
}

export function mcpUpdatePatch(value: McpServerInput): McpServerPatch {
  const patch: McpServerPatch = { name: value.name };
  if (value.transport !== 'stdio') {
    if (value.url) patch.url = value.url;
    if (value.auth) patch.auth = value.auth;
    if (Object.keys(value.headers).length > 0) patch.headers = value.headers;
    return patch;
  }
  if (value.command) patch.command = value.command;
  if (value.args.length > 0) patch.args = value.args;
  if (Object.keys(value.env).length > 0) patch.env = value.env;
  return patch;
}

export interface McpStatusBadge {
  label: string;
  dotClass: string;
  spin: boolean;
}

export function mcpStatusBadge(
  status: McpConnectionStatus,
  toolCount: number | null,
): McpStatusBadge {
  switch (status) {
    case 'connecting':
      return { label: i18nT('connectors.connecting'), dotClass: 'text-ink-3', spin: true };
    case 'connected':
      return {
        label:
          toolCount === null
            ? i18nT('connectors.connected')
            : i18nT('connectors.connected_tools', { value0: toolCount }),
        dotClass: 'bg-success',
        spin: false,
      };
    case 'disconnected':
      return { label: i18nT('connectors.not_connected'), dotClass: 'bg-ink-3/40', spin: false };
    case 'error':
      return { label: i18nT('connectors.connection_failed'), dotClass: 'bg-danger', spin: false };
  }
}
