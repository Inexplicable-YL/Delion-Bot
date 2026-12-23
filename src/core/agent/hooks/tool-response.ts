import { searchResult } from './search-adapter';
import { z } from 'zod';
import type { HookInput } from './events';
import { hookPath } from './tool-input';
import { editBlocks } from './patch';

const textBlocks = z.array(z.object({ type: z.literal('text'), text: z.string() }));
const commandResult = z.object({
  output: z.string().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  exitCode: z.number().nullable().optional(),
  timedOut: z.boolean().optional(),
  taskId: z.string().optional(),
  error: z.string().optional(),
  full_output_path: z.string().optional(),
  output_truncated: z.boolean().optional(),
});
const page = z.object({
  output: z.string(),
  truncated: z.boolean(),
  next: z.object({ offset: z.number().optional() }).nullable().optional(),
});

function textResult(input: HookInput) {
  const result = textBlocks.safeParse(input.tool_response);
  if (result.success) return result.data.map((block) => block.text).join('\n');
  if (typeof input.tool_response === 'string') return input.tool_response;
  return JSON.stringify(input.tool_response ?? '');
}

function commandFields(input: HookInput) {
  const text = textResult(input);
  try {
    const result = commandResult.safeParse(JSON.parse(text));
    if (result.success && Object.keys(result.data).length) return result.data;
  } catch {
    return { output: text };
  }
  return { output: text };
}

function commandResponse(input: HookInput) {
  const result = commandFields(input);
  return {
    stdout: result.stdout ?? result.output ?? '',
    stderr: result.stderr ?? result.error ?? '',
    interrupted: result.timedOut ?? input.tool_facts?.timed_out ?? false,
    isImage: false,
    ...(result.full_output_path && { rawOutputPath: result.full_output_path }),
    ...(result.taskId && { backgroundTaskId: result.taskId }),
    ...(result.output_truncated && { truncated: true }),
    ...(result.exitCode !== undefined && { exitCode: result.exitCode }),
  };
}

function readResponse(input: HookInput) {
  const result = page.safeParse(input.tool_structured_response);
  const text = result.success ? result.data.output : textResult(input);
  const path = input.tool_input?.path;
  const offset = input.tool_input?.offset;
  const startLine = typeof offset === 'number' ? offset : 1;
  const numLines = text ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
  const truncated = result.success && result.data.truncated;
  return {
    type: 'text',
    file: {
      filePath: typeof path === 'string' ? hookPath(path, input.cwd) : undefined,
      content: text,
      startLine,
      numLines,
      ...(!truncated && { totalLines: startLine + numLines - 1 }),
      ...(truncated && { truncatedByTokenCap: true }),
    },
  };
}

function changeResponse(input: HookInput) {
  const args = input.tool_input;
  if (!args || typeof args.path !== 'string') return;
  const filePath = hookPath(args.path, input.cwd);
  if (input.tool_name === 'write') {
    return { filePath, content: args.content, output: textResult(input) };
  }
  const changes = editBlocks(args);
  if (!changes) return;
  if (changes.length > 1)
    return {
      filePath,
      edits: changes.map((change) => ({
        oldString: change.oldText,
        newString: change.newText,
        replaceAll: false,
      })),
      output: textResult(input),
    };
  return {
    filePath,
    oldString: changes[0]!.oldText,
    newString: changes[0]!.newText,
    replaceAll: false,
    output: textResult(input),
  };
}

export function claudeResponse(input: HookInput) {
  switch (input.tool_name) {
    case 'command':
    case 'bash':
    case 'powershell':
      return commandResponse(input);
    case 'read': {
      const image = input.tool_facts?.images?.[0];
      if (image)
        return { type: 'image', file: { mimeType: image.mime, originalSize: image.bytes } };
      return readResponse(input);
    }
    case 'task': {
      const facts = input.tool_facts;
      if (!facts?.task_id) return textResult(input);
      return {
        agentId: facts.task_id,
        status: facts.status,
        content: input.tool_response,
        totalDurationMs: input.tool_duration_ms,
      };
    }
    case 'write':
    case 'edit':
      return changeResponse(input) ?? input.tool_response;
    case 'find':
    case 'grep':
    case 'ls':
      return searchResult(input, textResult(input));
    default:
      if (input.mcp_server)
        return {
          content: input.tool_response,
          isError: input.is_error ?? false,
          ...(input.tool_structured_response !== undefined && {
            structuredContent: input.tool_structured_response,
          }),
        };
      return input.tool_structured_response ?? input.tool_response;
  }
}

export function codexResponse(input: HookInput) {
  if (
    input.tool_name === 'command' ||
    input.tool_name === 'bash' ||
    input.tool_name === 'powershell'
  ) {
    const result = commandFields(input);
    return {
      output:
        result.output ?? [result.stdout, result.stderr, result.error].filter(Boolean).join('\n'),
      ...(result.exitCode !== null &&
        result.exitCode !== undefined && { exit_code: result.exitCode }),
      ...(input.tool_duration_ms !== undefined && { duration_ms: input.tool_duration_ms }),
      ...(result.timedOut && { timed_out: true }),
      ...(result.taskId && { task_id: result.taskId }),
    };
  }
  return input.tool_structured_response ?? textResult(input);
}

export function compatibleResult(original: unknown, proposed: unknown): boolean {
  if (original === null || proposed === null) return original === proposed;
  if (Array.isArray(original)) {
    if (!Array.isArray(proposed)) return false;
    if (!original.length) return !proposed.length;
    return proposed.every((value, index) =>
      compatibleResult(original[index] ?? original[0], value),
    );
  }
  if (typeof original !== 'object') return typeof original === typeof proposed;
  if (typeof proposed !== 'object' || Array.isArray(proposed)) return false;
  if (Object.keys(original).length !== Object.keys(proposed).length) return false;
  for (const [key, value] of Object.entries(original)) {
    if (!Object.hasOwn(proposed, key) || !compatibleResult(value, Reflect.get(proposed, key)))
      return false;
  }
  return true;
}
