import { on } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { NestedToolCallRecord } from '@earendil-works/pi-ai';
import { clampTimeout, deadline, timeoutOf, withDeadline } from '../agent/timeout';
import { hostPorts } from '../ports';

const maxCalls = 32;
const maxOutput = 16_384;
export const runCodePrompt = `## Programmatic tool calls
- Prefer run_code for several related lookups or when only a small part of a large result matters. Use direct tools for single calls, images and background jobs.
- Write an async JavaScript function body. Use await tools.NAME(args) with the listed bindings and their direct JSON arguments. Use Promise.all for independent reads and searches (up to 8 at once). Commands run alone in order. Await dependent steps separately.
- Only return the evidence needed for the next step. Check pagination, search limits and command output_truncated before drawing conclusions. Variables are local to one call. No Node APIs, network APIs, imports or console.
- Each call follows the session permissions and approvals. Tool failures throw an Error with toolName and message. Handle expected errors with try/catch. Respect denials. Stopping or timing out does not undo earlier commands. Check effects before retrying.`;
const description = `Filter tool results in isolated QuickJS. Return a string or JSON value. Limit: ${maxCalls} calls, ${maxOutput} returned characters. Set timeout on run_code itself.`;
const signatures = {
  read: 'tools.read(args) → {output, truncated, next} for a text page',
  grep: 'tools.grep(args) → {matches, limited, skippedFiles?}',
  sandbox_command:
    'tools.sandbox_command(args) → {exitCode, output, output_truncated?, full_output_path?} (foreground only, omit background; command timeout stops that command within the program deadline)',
};
const bindings = (tools: readonly { name: string }[]) =>
  tools
    .map((tool) => tool.name)
    .filter((name): name is keyof typeof signatures => Object.hasOwn(signatures, name));

type WorkerMessage =
  { calls: { name: keyof typeof signatures; args: string }[] } | { text: string; isError: boolean };

export const runCodeTool: ToolDefinition = {
  name: 'run_code',
  label: 'Run code',
  description,
  exposure: 'model-only',
  executionMode: 'sequential',
  prepareLoadout({ callable }) {
    const names = bindings(callable);
    const example = names.includes('grep')
      ? 'const [doc, hits] = await Promise.all([tools.read({path:"README.md"}), tools.grep({pattern:"TODO"})]); return {heading:doc.output.split("\\n")[0], count:hits.matches.length, limited:hits.limited};'
      : 'const docs = await Promise.all(["README.md","LICENSE"].map(path => tools.read({path}))); return docs.map(doc => doc.output.slice(0,100));';
    return {
      descriptions: {
        run_code: [
          description,
          ...names.map((name) => signatures[name]),
          'Example: ' + example,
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
      workerData: { code, names, maxCalls, maxOutput },
    });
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
        if ('text' in message) return finish(message.text, message.isError);
        const batch = message.calls.map(({ name, args }) => ({ name, args: JSON.parse(args) }));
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
        for (const { name, args } of batch)
          calls.push({
            id: `${id}/${calls.length + 1}`,
            name,
            arguments: args,
            status: 'unfinished',
          });
        update();
        const replies = await withDeadline(limit, () =>
          Promise.all(
            batch.map(async ({ name, args }, index) => {
              const { result, isError, toolCall, durationMs } = await context.executeTool(
                name,
                args,
                { signal: limit.signal },
              );
              const image = result.content.some((block) => block.type === 'image');
              const text = image
                ? 'Use read directly for images.'
                : result.content
                    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
                    .join('\n');
              calls[start + index] = {
                id: toolCall.id,
                name,
                arguments: args,
                status: isError ? 'error' : 'ok',
                durationMs,
                ...(isError && { error: text.slice(0, 500) }),
              };
              update();
              return {
                text:
                  result.structuredContent && !isError && !image
                    ? JSON.stringify(result.structuredContent)
                    : text,
                isError: isError || image,
              };
            }),
          ),
        );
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
