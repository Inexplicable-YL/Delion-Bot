import { z } from 'zod';
import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import type { HookPayload } from './events';

export interface ToolOrigin {
  kind: 'connector' | 'program' | 'delegation' | 'builtin';
  invocation: 'direct' | 'nested';
  server?: string;
  parent?: string;
  root?: string;
  depth: number;
}

export interface ToolFacts {
  kind: 'command' | 'task' | 'connector' | 'file' | 'tool';
  error_code?: string;
  status?: string;
  task_id?: string;
  exit_code?: number;
  timed_out?: boolean;
  output_path?: string;
  truncated?: boolean;
  incomplete?: boolean;
  continuation?: { offset?: number; byteOffset?: number };
  images?: { mime: string; bytes: number }[];
  usage?: { input: number; output: number; total: number };
}

const errorCode = z
  .string()
  .max(100)
  .regex(/^[A-Z0-9_-]+$/);
const commandDetail = z.object({
  command: z.object({
    taskId: z.string().optional(),
    exitCode: z.int().optional(),
    timedOut: z.boolean().optional(),
  }),
  errorCode: errorCode.optional(),
  truncated: z.boolean().optional(),
  captureIncomplete: z.boolean().optional(),
  outputPath: z.string().optional(),
});
const taskDetail = z.object({
  taskId: z.string(),
  status: z.string().optional(),
});
const connectorDetail = z.object({
  truncated: z.boolean().optional(),
  savedConnectorPath: z.string().optional(),
  errorCode: errorCode.optional(),
});
const fileDetail = z.object({
  truncated: z.boolean().optional(),
  next: z
    .object({ offset: z.int().optional(), byteOffset: z.int().optional() })
    .nullable()
    .optional(),
});
const failure = z.object({ errorCode });

export function toolOrigin(
  name: string,
  server: string | undefined,
  parent?: { name: string; origin: ToolOrigin },
) {
  const kind: ToolOrigin['kind'] = server
    ? 'connector'
    : name === 'run_code'
      ? 'program'
      : name === 'task'
        ? 'delegation'
        : 'builtin';
  const origin: ToolOrigin = {
    kind,
    invocation: parent ? 'nested' : 'direct',
    depth: parent ? parent.origin.depth + 1 : 0,
    ...(server && { server }),
    ...(parent && { parent: parent.name, root: parent.origin.root ?? parent.name }),
  };
  return origin;
}

function commandFacts(details: unknown, isError: boolean): ToolFacts | undefined {
  const parsed = commandDetail.safeParse(details);
  if (!parsed.success) return;
  const { command, errorCode, truncated, outputPath, captureIncomplete } = parsed.data;
  const status = command.timedOut
    ? 'timeout'
    : isError || (command.exitCode !== undefined && command.exitCode !== 0)
      ? 'failed'
      : command.taskId
        ? 'background'
        : 'completed';
  return {
    kind: 'command',
    status,
    ...(command.taskId && { task_id: command.taskId }),
    ...(command.exitCode !== undefined && { exit_code: command.exitCode }),
    ...(command.timedOut && { timed_out: true }),
    ...(errorCode && { error_code: errorCode }),
    ...(truncated && { truncated: true }),
    ...(captureIncomplete && { incomplete: true }),
    ...(outputPath && { output_path: outputPath }),
  };
}

function taskFacts(details: unknown): ToolFacts | undefined {
  const parsed = taskDetail.safeParse(details);
  if (!parsed.success) return;
  return { kind: 'task', task_id: parsed.data.taskId, status: parsed.data.status };
}

function fileFacts(details: unknown): ToolFacts | undefined {
  const parsed = fileDetail.safeParse(details);
  if (!parsed.success) return;
  return {
    kind: 'file',
    truncated: parsed.data.truncated,
    continuation: parsed.data.next ?? undefined,
  };
}

function connectorFacts(details: unknown): ToolFacts | undefined {
  const parsed = connectorDetail.safeParse(details);
  if (!parsed.success) return;
  const { truncated, savedConnectorPath, errorCode } = parsed.data;
  return { kind: 'connector', truncated, output_path: savedConnectorPath, error_code: errorCode };
}

function detailsOf(event: ToolResultEvent, origin: ToolOrigin | undefined) {
  if (origin?.kind === 'connector') return connectorFacts(event.details);
  switch (event.toolName) {
    case 'command':
      return commandFacts(event.details, event.isError);
    case 'task':
    case 'task_output':
    case 'task_stop':
      return taskFacts(event.details);
    case 'read':
    case 'find':
    case 'ls':
    case 'grep':
      return fileFacts(event.details);
  }
}

export function resultFacts(event: ToolResultEvent, origin: ToolOrigin | undefined): ToolFacts {
  const details: ToolFacts = detailsOf(event, origin) ?? { kind: 'tool' };
  if (event.isError && !details.error_code) {
    const parsed = failure.safeParse(event.details);
    if (parsed.success) details.error_code = parsed.data.errorCode;
  }
  const images = event.content.filter((item) => item.type === 'image');
  if (images.length)
    details.images = images.map((item) => ({
      mime: item.mimeType,
      bytes: Buffer.byteLength(item.data, 'base64'),
    }));
  if (event.usage)
    details.usage = {
      input: event.usage.input,
      output: event.usage.output,
      total: event.usage.totalTokens,
    };
  return details;
}

export function resultPayload(event: ToolResultEvent, origin: ToolOrigin | undefined): HookPayload {
  const facts = resultFacts(event, origin);
  const text = event.content.filter((block) => block.type === 'text');
  const failed =
    event.isError ||
    facts.timed_out === true ||
    (facts.exit_code !== undefined && facts.exit_code !== 0);
  return {
    tool_origin: origin,
    tool_facts: facts,
    tool_response: text,
    tool_structured_response: event.structuredContent,
    is_error: failed,
    ...(failed && {
      error: text.map((block) => block.text).join('\n') || facts.error_code || 'TOOL_ERROR',
    }),
  };
}
