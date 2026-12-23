import type { ToolInfo } from '@earendil-works/pi-coding-agent';
import type { JsonValue } from '@earendil-works/pi-ai';
import { isDeepStrictEqual } from 'node:util';
import { channel } from 'node:diagnostics_channel';

export type HookArguments = Record<string, JsonValue>;
export type ValidateRewrite = (input: HookArguments) => Promise<HookArguments>;
const rewrites = channel('nisyro.hook.rewrite');

interface RewriteTarget {
  name: string;
  id: string;
  server?: string;
  parentId?: string;
  definition: () => ToolInfo | undefined;
}

function toolIdentity(tool: ToolInfo) {
  return JSON.stringify([tool.name, tool.namespace?.name, tool.sourceInfo, tool.parameters]);
}

function assertKnownFields(tool: ToolInfo, input: HookArguments) {
  const schema = tool.parameters as {
    properties?: Record<string, unknown>;
    additionalProperties?: unknown;
    patternProperties?: unknown;
    anyOf?: unknown;
    oneOf?: unknown;
    allOf?: unknown;
  };
  if (
    !schema.properties ||
    schema.additionalProperties ||
    schema.patternProperties ||
    schema.anyOf ||
    schema.oneOf ||
    schema.allOf
  )
    return;
  for (const field of Object.keys(input)) {
    if (!Object.hasOwn(schema.properties, field)) throw new Error('HOOK_UNEXPECTED_ARGUMENT');
  }
}

function checkBuiltin(name: string, input: HookArguments) {
  switch (name) {
    case 'command':
    case 'bash':
    case 'powershell': {
      const command = input.command;
      if (typeof command !== 'string' || !command.trim() || command.includes('\0'))
        throw new Error('HOOK_INVALID_COMMAND');
      if (
        input.sandbox_permissions === 'require_escalated' &&
        (typeof input.justification !== 'string' || !input.justification.trim())
      )
        throw new Error('HOOK_MISSING_JUSTIFICATION');
      return;
    }
    case 'read':
    case 'write':
    case 'edit':
    case 'delete':
    case 'mkdir': {
      const path = input.path;
      if (typeof path !== 'string' || !path.trim() || path.includes('\0'))
        throw new Error('HOOK_INVALID_FILE_PATH');
      if (name === 'edit' && input.edits && ('oldText' in input || 'newText' in input))
        throw new Error('HOOK_AMBIGUOUS_EDIT');
      return;
    }
    case 'web_fetch': {
      if (typeof input.url !== 'string' || !URL.canParse(input.url))
        throw new Error('HOOK_INVALID_URL');
      const url = new URL(input.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('HOOK_INVALID_URL');
      return;
    }
  }
}

export function rewriteValidator(target: RewriteTarget): ValidateRewrite {
  let identity: string | undefined;
  return async (input) => {
    const tool = target.definition();
    if (!tool || tool.name !== target.name) throw new Error('HOOK_UNKNOWN_TOOL');
    const initial = toolIdentity(tool);
    if (identity !== undefined && initial !== identity) throw new Error('HOOK_TOOL_CHANGED');
    if (target.server && tool.namespace?.name !== target.server)
      throw new Error('HOOK_TOOL_CHANGED');
    identity = initial;
    const { validateToolArguments } = await import('@earendil-works/pi-ai');
    const current = target.definition();
    if (!current || toolIdentity(current) !== initial) throw new Error('HOOK_TOOL_CHANGED');
    if (!target.server) assertKnownFields(current, input);
    let parsed: HookArguments;
    try {
      parsed = validateToolArguments(current, {
        type: 'toolCall',
        name: target.name,
        id: target.id,
        arguments: input,
      }) as HookArguments;
    } catch {
      throw new Error('HOOK_INVALID_ARGUMENTS');
    }
    if (!isDeepStrictEqual(parsed, input)) throw new Error('HOOK_ARGUMENT_COERCION');
    if (!target.server) checkBuiltin(target.name, parsed);
    if (rewrites.hasSubscribers)
      rewrites.publish({
        toolUseId: target.id,
        parentToolUseId: target.parentId,
        tool: target.name,
        fields: Object.keys(parsed).length,
        connector: !!target.server,
      });
    return parsed;
  };
}

export function replaceArguments(destination: Record<string, unknown>, values: HookArguments) {
  for (const key of Object.keys(destination)) Reflect.deleteProperty(destination, key);
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(destination, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
}
