import { on } from 'node:events';
import { aborted } from 'node:util';
import { Worker } from 'node:worker_threads';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { NestedToolCallRecord } from '@earendil-works/pi-ai';
import { clampTimeout, deadline, timeoutOf, withDeadline } from '../agent/timeout';
import { hostPorts } from '../ports';

const maxCalls = 32;
const maxOutput = 16_384;
const directOnly = new Set([
  'run_code',
  'ask_user',
  'exit_plan_mode',
  'get_goal',
  'update_goal',
  'task',
  'read_skill',
]);
const bindings = (tools: readonly { name: string }[]) =>
  tools.map(({ name }) => name).filter((name) => !directOnly.has(name));

export const runCodePrompt = `## Programmatic tool calls
- Prefer run_code for related operations, especially when filtering or transforming large results. Use direct calls for single operations, images, starting background work, user interaction, goals, plans and skills.
- Write an async JavaScript function body. Use await tools.NAME(args) with the direct tool's JSON arguments. Object.keys(tools) lists the bindings currently available. Use Promise.all for independent reads, searches and web lookups (up to 8 at once). Other calls run one at a time in order. Await dependent steps separately.
- Return only the evidence needed. Check pagination, search limits and command output_truncated. No Node APIs, network APIs, imports or console.
- store(key, value, description?) saves JSON for later programs in this live session (64 keys, 2 MiB total). load(key) returns a copy or undefined. load() lists keys and descriptions. Only a successful program commits stored values. Permission changes and session reloads clear them.
- Each call follows session permissions and approvals. Tool failures throw an Error with toolName and message. Handle expected errors with try/catch. Respect denials. Stopping or timing out does not undo completed operations. Check effects before retrying.`;
const description = `Compose available file, web, session, task, Delion and MCP tools in isolated QuickJS. Return a string or JSON value. Limit: ${maxCalls} calls, ${maxOutput} returned characters. Set timeout on run_code itself.`;
const signatures: Record<string, string> = {
  read: '{output, truncated, next} for text',
  ls: '{entries, limited}',
  session_search: 'array of {sessionId, title, updatedAt, running}',
  session_read: '{sessionId, title, turns, before?, ...}',
  task_list: 'array of tasks with taskId',
  find: '{matches, limited}',
  grep: '{matches, limited, skippedFiles?}',
  sandbox_command:
    '{exitCode, output, output_truncated?, full_output_path?} (foreground only, omit background)',
  web_search: '{query, provider, results}',
  web_fetch: '{title, text, nextOffset, truncated, document?, ...}',
};

type SavedValues = Map<string, { json: string; description: string }>;
type WorkerMessage =
  | { calls: { name: string; args: string }[] }
  | { text: string; isError: boolean; saved?: SavedValues };

export function createRunCodeTool(): ToolDefinition {
  let saved: SavedValues = new Map();
  return {
    name: 'run_code',
    label: 'Run code',
    description,
    exposure: 'model-only',
    executionMode: 'sequential',
    prepareLoadout({ callable }) {
      const names = bindings(callable);
      return {
        descriptions: {
          run_code: [
            description,
            'Use await tools.NAME(args) for available tools except ' +
              [...directOnly].join(', ') +
              '. No arguments needed for tools with no required parameters. Results are structured data, decoded JSON or plain text (including saved paths).',
            ...names
              .filter((name) => Object.hasOwn(signatures, name))
              .map((name) => `tools.${name}(args) → ${signatures[name]}`),
            ...(names.includes('read') && names.includes('find')
              ? [
                  'Example: const {matches, limited} = await tools.find({pattern:"*.md"}); const pages = await Promise.all(matches.slice(0,5).map(path => tools.read({path}))); store("docs", pages); return {titles: pages.map(p => p.output.split("\\n")[0]), limited};',
                ]
              : []),
          ].join('\n'),
        },
      };
    },
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: 32_768 },
        description: {
          type: 'string',
          maxLength: 160,
          description: "Briefly describe the task in the user's language.",
        },
        timeout: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 600,
          description:
            'Whole program in seconds including tool calls but excluding approvals. Default 120, maximum 600.',
        },
      },
      required: ['code'],
    } as ToolDefinition['parameters'],
    async execute(
      id,
      { code, timeout }: { code: string; timeout?: number },
      signal,
      onUpdate,
      context,
    ) {
      const seconds = clampTimeout(timeout, 120, 600);
      using limit = deadline(signal, seconds * 1000, 'RUN_CODE_TIMEOUT');
      limit.signal.throwIfAborted();
      const names = bindings(context.tools);
      const worker = new Worker(hostPorts().paths.quickjsWorker(), {
        workerData: { code, names, maxCalls, maxOutput, saved },
      });
      const stopped = aborted(limit.signal, worker);
      const calls: NestedToolCallRecord[] = [];
      const update = () => onUpdate?.({ content: [], details: { calls: [...calls] } });
      const finish = (text: string, isError: boolean) => ({
        content: [{ type: 'text' as const, text: text.slice(0, maxOutput) }],
        details: undefined,
        isError,
      });
      try {
        for await (const [message] of on(worker, 'message', {
          signal: limit.signal,
          close: ['exit'],
        }) as AsyncIterable<[WorkerMessage]>) {
          limit.signal.throwIfAborted();
          if ('text' in message) {
            if (message.saved) saved = message.saved;
            return finish(message.text, message.isError);
          }
          const batch = message.calls.map(({ name, args }) => ({
            name,
            args: JSON.parse(args),
            bytes: Buffer.byteLength(args),
          }));
          if (calls.length + batch.length > maxCalls)
            return finish('Tool call limit exceeded. Split the work into smaller programs.', true);
          for (const { name, args } of batch) {
            if (!names.includes(name)) return finish('Tool unavailable.', true);
            if (!args || typeof args !== 'object' || Array.isArray(args))
              return finish('Expected a tool argument object.', true);
            if (name === 'sandbox_command' && args.background)
              return finish('Use a direct command for background work.', true);
          }
          const start = calls.length;
          for (const { name, args, bytes } of batch)
            calls.push({
              id: `${id}/${calls.length + 1}`,
              name,
              ...(bytes <= 8192 ? { arguments: args } : { argumentsBytes: bytes }),
              status: 'unfinished',
            });
          update();
          const pending = withDeadline(limit, () =>
            Promise.all(
              batch.map(async ({ name, args }, index) => {
                const { result, isError, toolCall, durationMs } = await context.executeTool(
                  name,
                  args,
                  { signal: limit.signal },
                );
                limit.signal.throwIfAborted();
                const text = result.content
                  .flatMap((block) => (block.type === 'text' ? [block.text] : []))
                  .join('\n');
                const requiresDirect =
                  result.structuredContent === undefined &&
                  (name === 'read' || !text) &&
                  result.content.some((block) => block.type === 'image');
                const failed = isError || requiresDirect;
                const output = requiresDirect ? 'Use the tool directly for images.' : text;
                calls[start + index] = {
                  ...calls[start + index]!,
                  id: toolCall.id,
                  status: failed ? 'error' : 'ok',
                  durationMs,
                  ...(failed && { error: output.slice(0, 500) }),
                };
                update();
                return {
                  text:
                    !failed && result.structuredContent !== undefined
                      ? JSON.stringify(result.structuredContent)
                      : output,
                  isError: failed,
                };
              }),
            ),
          );
          const replies = await Promise.race([pending, stopped]);
          limit.signal.throwIfAborted();
          worker.postMessage(replies);
        }
        return finish('QuickJS worker stopped unexpectedly.', true);
      } catch (error) {
        if (timeoutOf(limit.signal, 'RUN_CODE_TIMEOUT'))
          return finish(
            `Program timed out after ${seconds}s. Check completed effects before retrying. Split the work or increase run_code timeout up to 600 seconds.`,
            true,
          );
        signal?.throwIfAborted();
        return finish(error instanceof Error ? error.message : String(error), true);
      } finally {
        await worker.terminate();
      }
    },
  };
}
