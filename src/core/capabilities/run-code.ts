import { programLimits } from '../agent/turn/execution/program/budget';
import { ProgramStorage, ProgramStorageConflict } from '../agent/turn/execution/program/storage';
import { ProgramScheduler, type ChildRequest } from '../agent/turn/execution/program/scheduler';
import { ProgramMessages, ProgramProtocolError } from '../agent/turn/execution/program/messages';
import { ProgramReport } from '../agent/turn/execution/program/report';
import { repairRuntimeToolInput } from '../agent/turn/assembly/repair';
import { validateToolArguments as inspectArguments } from '../agent/turn/execution/value';
import { toolSignature } from '../agent/turn/assembly/schema-signature';
import { issueListingTooCostly } from '../agent/turn/assembly/schema-cost';
import { Redactor } from '../data/diagnostics/redact';
import {
  boundedProgramCatalog,
  inspectParameters,
  inspectProgramTools,
  type ProgramLookup,
} from './catalog/program';
import { catalogBudget, type CatalogModel } from './catalog/definition';
import { inspectStoredValues } from './catalog/stored';
import { ProgramTaskReads } from '../agent/tasks/program-reads';
import { ProgramTodos } from './todo';
import { readTodoResult } from '../protocol/todo';
import { toolFacts, type ExecutionFacts } from '../agent/tools/execution-facts';
import { on } from 'node:events';

import { Worker } from 'node:worker_threads';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ImageContent, NestedToolCallRecord, TextContent } from '@earendil-works/pi-ai';
import { clampTimeout, deadline, timeoutOf, withDeadline } from '../agent/tools/timeout';
import { hostPorts } from '../ports';
import { INLINE_IMAGE_MAX } from '../protocol/chat-input';
import { maxProgramChars, type runCodeScripts } from './run-code-scripts';
import {
  createProgramOutput,
  deliverProgramResult,
  programTruncation,
  type SavedProgramOutput,
} from './run-code-output';
import { TOOL_SEARCH_TOOL, type ToolDisclosure } from './tool-search';
import { connectorRecords, type ConnectorSchemaRecord } from './connector-results';
import { SITE_DEPLOY_TOOL } from './site-deploy';

const defaultSeconds = 120;
const defaultCalls = 100;
const maxRecordedCalls = 256;
const maxConcurrentToolCalls = 16;
const parallelTools = new Set(['read', 'grep', 'ls', 'find', 'web_fetch', 'web_search']);
export const PENDING_IMAGE_COUNT = Symbol('nisyro-pending-image-count');
export const directOnly: ReadonlySet<string> = new Set([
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

const runCodePrompt = `## Programmatic tool calls
- Call the tools in the latest run_code catalog only inside run_code, even for a single operation. Call visible controls directly. Never nest run_code.
- Write an async JavaScript function body. Use await tools.NAME(args) with the listed JSON arguments. Omit args for tools with no required arguments. Object.keys(tools) lists the bindings currently available. Use Promise.all for independent reads, searches and web lookups (up to ${maxConcurrentToolCalls} at once). Other calls run alone in order. Await every call. Await dependent steps separately. PTC_UNAWAITED_CALLS reports unsent and queued calls that did not run, and started calls whose effects must be checked before retrying.
- Return only the evidence needed. Check pagination, search limits and command output_truncated. No Node APIs, network APIs or console. Inline programs cannot import modules.
- To inspect an image, await tools.read({path}). Tool images attach automatically in call order, subject to the model's per-message and per-request limits and up to ${INLINE_IMAGE_MAX} per program. Only metadata is available to the script. Read only the images you need.
- store(key, value, description?) saves JSON for later programs in this live session (64 keys, 2 MiB total). load(key) returns a copy or undefined. load() lists keys and descriptions. storageUsage() returns {keys,maxKeys,bytes,maxBytes} including descriptions. forget(key) releases a stored value and returns whether it existed. Only a successful program commits writes and deletions. Permission changes and session reloads clear them.
- Each call follows session permissions and approvals. Every call resolves to {isError,data,error,truncation}. Check truncation.truncated for partial results. When truncation.hasMore is true, spread truncation.next over the original arguments to continue. A truncated result without next has no guaranteed continuation. Use truncation.full_output_path with read or grep when provided. When structured data has accompanying text, result.text contains the text blocks. Check isError before using data. On failure error has code, message, toolName and toolCallId. PTC_TOOL_CALL_LIMIT_EXCEEDED means the call did not run. PTC_RESULT_TOO_LARGE means it ran but the result exceeded 2 MiB. Check error.toolSucceeded and read error.full_output_path when present. PTC_STORAGE_CONFLICT means concurrent changes prevented committing stored values. Inspect storage and completed effects before retrying. Respect denials. Stopping or timing out does not undo completed operations. Check effects before retrying.`;
const description = `Compose available file, web, session, task, Nisyro and MCP tools in isolated QuickJS. Return a string or JSON value. The budget is ${defaultCalls} calls per ${defaultSeconds} seconds of run_code timeout, rounded up and capped at ${maxRecordedCalls}. Failed calls count. Large returns (up to 64 KiB inline, less on small windows) include a preview and full_output_path for read or grep.`;
const signatures: Record<string, string> = {
  read: '{output, truncated, next} for text (up to 512 KiB per page; pass ...next with path to continue) or {type:"image", mimeType, note} for images',
  ls: '{entries, limited}',
  recall_output:
    '{items, before?} for a list, or {ref, tool, text, offset, length, nextOffset?} for a saved output. Use input:true for recorded write, edit or run_code arguments as JSON text.',
  session_search:
    'array of {sessionId, title, updatedAt, running} or {sessions, next?} for paged results',
  session_read:
    '{turns, before?}, {results, before?} for a text query, or {turnId, section, text, offset, length, nextOffset?} for one original field',
  task_list: 'array of tasks with taskId, state and startedAt, or {tasks, total, nextOffset?}',
  find: '{matches, limited}',
  grep: '{matches, limited, skippedFiles?}',
  command:
    '{exitCode, output, output_truncated?, full_output_path?} or a task ID if the schema allows background:true',
  task_output:
    'Use format:"json" for {taskId, kind, status, exitCode?, error?, waitTimedOut, notified, collected, reply?, output?, nextOffset?, hasMore?, output_truncated}. Omit offset to advance the log cursor. query or tail inspects without collecting. Follow truncation.next for another match or an earlier page.',
  web_search: '{query, provider, results}',
  web_fetch: '{title, text, nextOffset, truncated, document?, ...}',
  [TOOL_SEARCH_TOOL]:
    '{tools, hint?, nextOffset?, schema?, nextSchemaOffset?} or {items, total, nextOffset?} for browsing',
};

function argumentType(schema: unknown, depth = 0): string {
  if (schema === false) return 'never';
  if (!schema || typeof schema !== 'object' || depth > 5) return 'unknown';
  const {
    type,
    properties,
    required,
    items,
    enum: choices,
    const: literal,
    anyOf,
    oneOf,
    allOf,
    description,
    ...constraints
  } = schema as Record<string, unknown>;
  const nested = (value: unknown) => argumentType(value, depth + 1);
  const parts: string[] = [];
  if (Array.isArray(choices)) parts.push(choices.map((value) => JSON.stringify(value)).join('|'));
  else if (literal !== undefined) parts.push(JSON.stringify(literal));
  else {
    const fields =
      properties && typeof properties === 'object'
        ? (properties as Record<string, unknown>)
        : undefined;
    const mandatory = new Set(
      Array.isArray(required) ? required.filter((key) => typeof key === 'string') : [],
    );
    const types = Array.isArray(type)
      ? type
      : [type ?? (fields || mandatory.size ? 'object' : undefined)];
    const variants = types
      .map((kind) => {
        if (kind === 'object' && (fields || mandatory.size)) {
          const keys = new Set([...Object.keys(fields ?? {}), ...mandatory]);
          return (
            '{' +
            [...keys]
              .map(
                (key) =>
                  (/^[a-z_$][\w$]*$/i.test(key) ? key : JSON.stringify(key)) +
                  (mandatory.has(key) ? ':' : '?:') +
                  nested(fields?.[key]),
              )
              .join(',') +
            '}'
          );
        }
        if (kind === 'array') return `Array<${nested(items)}>`;
        return typeof kind === 'string' ? kind : '';
      })
      .filter(Boolean);
    if (variants.length) parts.push(variants.join('|'));
  }
  if (Array.isArray(anyOf)) parts.push(anyOf.map(nested).join('|'));
  if (Array.isArray(oneOf)) parts.push(`oneOf(${oneOf.map(nested).join('|')})`);
  if (Array.isArray(allOf)) parts.push(...allOf.map(nested));
  const signature =
    parts.length > 1 ? parts.map((part) => `(${part})`).join('&') : (parts[0] ?? 'unknown');
  const notes = Object.entries(constraints)
    .filter(([key]) => !['$schema', 'title', 'examples'].includes(key))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  if (typeof description === 'string' && description) notes.push(description.trim());
  return notes.length ? `${signature} [${notes.join(' ')}]` : signature;
}

export function runCodeCatalog(tools: ToolDefinition[], model?: CatalogModel) {
  const children = tools.filter(
    ({ name, exposure }) =>
      !directOnly.has(name) && exposure !== 'deferred' && exposure !== 'model-only',
  );
  const aliases = new Set<string>();
  const lines = [
    'Current run_code tools. Use only these bindings inside run_code, even for one call. Signatures describe JSON arguments and result.data. Brackets after types describe constraints. oneOf requires exactly one match. Success data is structured content, decoded JSON or plain text.',
    ...children.map(({ name, description, parameters }) => {
      if (
        Object.hasOwn(parameters, '$defs') ||
        Object.hasOwn(parameters, 'definitions') ||
        Object.hasOwn(parameters, '$ref')
      ) {
        const shape = toolSignature(name, parameters, 'Promise<ToolResult>', aliases);
        return [...shape.aliases, ...shape.lines, description.trim()].join('\n');
      }
      if (issueListingTooCostly(parameters, {}))
        return `tools[${JSON.stringify(name)}](args:object) ? ${description.trim()}`;
      return `tools[${JSON.stringify(name)}](args:${argumentType(parameters)})${Object.hasOwn(signatures, name) ? ' → ' + signatures[name] : ''} — ${description.trim()}`;
    }),
    ...(children.some(({ name }) => name === TOOL_SEARCH_TOOL)
      ? [
          `On-demand connector tools are not listed here or in Object.keys(tools). Load them with tools.${TOOL_SEARCH_TOOL}({query}), then call tools.NAME.`,
        ]
      : []),
    ...(children.some(({ name }) => name === 'read') && children.some(({ name }) => name === 'find')
      ? [
          'Example: const found = await tools.find({pattern:"*.md"}); if(found.isError) return found.error; const {matches,limited} = found.data; const pages = await Promise.all(matches.slice(0,5).map(path => tools.read({path}))); store("docs", pages); return {titles: pages.map(p => p.isError ? p.error : p.data.output.split("\\n")[0]), limited};',
        ]
      : []),
  ];
  return boundedProgramCatalog(
    children.map(({ name }, index) => ({ name, signature: lines[index + 1]! })),
    lines.join('\n'),
    model,
  );
}

export function createRunCodeTool(
  session: string,
  disclosure: ToolDisclosure,
  loadScript?: ReturnType<typeof runCodeScripts>['load'],
): ToolDefinition & { hasStoredValues: () => boolean } {
  const storage = new ProgramStorage();
  return {
    hasStoredValues: () => storage.snapshot.size > 0,
    name: 'run_code',
    label: 'Run code',
    description: [
      description,
      runCodePrompt,
      loadScript &&
        'Provide exactly one of inspect, code or path. A saved script runs its default export with args (default null) and the tools and permissions available now.',
    ]
      .filter(Boolean)
      .join('\n'),
    exposure: 'model-only',
    executionMode: 'sequential',
    prepareLoadout: ({ registered }) => ({ hiddenDeclarations: bindings(registered) }),
    parameters: {
      type: 'object',
      properties: {
        inspect: inspectParameters,
        code: { type: 'string', minLength: 1, maxLength: maxProgramChars },
        ...(loadScript && {
          path: {
            type: 'string',
            minLength: 1,
            description: 'Saved script path returned by save_run_code_script.',
          },
          args: {
            anyOf: ['object', 'array', 'string', 'number', 'boolean', 'null'].map((type) => ({
              type,
            })),
            description: 'JSON argument for the saved script.',
          },
        }),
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
    } as ToolDefinition['parameters'],
    async execute(
      id,
      {
        inspect,
        code,
        path,
        args,
        timeout,
      }: {
        inspect?: ProgramLookup;
        code?: string;
        path?: string;
        args?: unknown;
        timeout?: number;
      },
      signal,
      onUpdate,
      context,
    ) {
      if (inspect) {
        signal?.throwIfAborted();
        if (code !== undefined || path !== undefined || args !== undefined)
          throw new Error('Use inspect without code, path or args.');
        const names = new Set(bindings(context.tools));
        for (const tool of disclosure.deferred)
          if (!disclosure.loaded.has(tool.name)) names.delete(tool.name);
        const budget = catalogBudget(context.model);
        const page = inspect.stored
          ? inspectStoredValues(storage.snapshot, inspect, budget)
          : inspectProgramTools(context.tools, names, signatures, inspect, budget);
        return {
          content: [{ type: 'text', text: JSON.stringify(page) }],
          details: { inspection: true, truncated: 'nextOffset' in page },
        };
      }
      if (path !== undefined && !loadScript) throw new Error('Script execution is disabled.');
      if (Boolean(code?.trim()) === Boolean(path?.trim()))
        throw new Error('Provide exactly one of code or path.');
      if (args !== undefined && !path) throw new Error('Use args only with a saved script path.');
      const seconds = clampTimeout(timeout, defaultSeconds, 600);
      const maxCalls = Math.min(
        maxRecordedCalls,
        Math.ceil((seconds * defaultCalls) / defaultSeconds),
      );
      using limit = deadline(signal, seconds * 1000, 'RUN_CODE_TIMEOUT');
      limit.signal.throwIfAborted();
      const timeoutResult = () => ({
        content: [
          {
            type: 'text' as const,
            text: `Program timed out after ${seconds}s. Check completed effects before retrying. Split the work or increase run_code timeout up to 600 seconds.`,
          },
        ],
        details: { previews: {}, errorCode: 'RUN_CODE_TIMEOUT' },
        isError: true,
      });
      let script;
      try {
        script =
          path && loadScript
            ? { ...(await loadScript(path, limit.signal)), args: JSON.stringify(args ?? null) }
            : undefined;
        limit.signal.throwIfAborted();
      } catch (error) {
        if (timeoutOf(limit.signal, 'RUN_CODE_TIMEOUT')) return timeoutResult();
        signal?.throwIfAborted();
        throw error;
      }
      const deferred = new Set(disclosure.deferred.map(({ name }) => name));
      const callable = bindings(context.tools);
      const names = callable.filter((name) => !deferred.has(name) || disclosure.loaded.has(name));
      const unloaded = callable.filter((name) => !names.includes(name));
      const saved = storage.snapshot;
      const worker = new Worker(hostPorts().paths.quickjsWorker(), {
        workerData: { code, script, names, unloaded, maxCalls, saved, limits: programLimits },
      });
      const stop = new AbortController();
      const cancellation = AbortSignal.any([limit.signal, stop.signal]);
      using taskReads = new ProgramTaskReads();
      const todos = new ProgramTodos();
      const savedOutputs: SavedProgramOutput[] = [];
      const programOutput = createProgramOutput(
        session,
        cancellation,
        (output) => savedOutputs.push(output),
        context.model?.contextWindow,
      );
      let terminate = false;
      const report = new ProgramReport(session, id, maxCalls);
      const protocol = new ProgramMessages(callable, maxCalls);
      const scheduler = new ProgramScheduler({
        slots: maxConcurrentToolCalls,
        maxCalls,
        parallel: parallelTools,
        signal: cancellation,
        execute: (request) => executeChild(request),
        failed: (error) => stop.abort(error),
        refused: (requestId) => worker.postMessage({ requestId, refused: true }),
      });
      const calls: NestedToolCallRecord[] = [];
      const limits = context.model?.inputLimits?.images;
      const supportsImages = !context.model || context.model.input.includes('image');
      const maxImages = supportsImages
        ? Math.min(INLINE_IMAGE_MAX, limits?.maxPerMessage ?? Infinity)
        : 0;
      const images: { index: number; image: ImageContent; note?: string }[] = [];
      let omitted = 0;
      const previews: Record<string, string> = {};
      const siteDeployments: unknown[] = [];
      const executionFacts = new Map<string, ExecutionFacts>();
      const connectorSchemas = new Map<string, ConnectorSchemaRecord>();
      const update = () =>
        onUpdate?.({
          content: [],
          details: {
            calls: [...calls],
            previews: { ...previews },
            ...(todos.result && { todoResult: todos.result }),
          },
        });
      const finish = (text: string, isError: boolean, errorCode?: string) => {
        const content: (TextContent | ImageContent)[] = [{ type: 'text', text }];
        let imageLimit = maxImages;
        if (images.length && limits?.maxPerRequest !== undefined) {
          const history = context.sessionManager?.buildSessionProjection().messages ?? [];
          const existing = history.reduce((count, message) => {
            const content = 'content' in message ? message.content : undefined;
            return (
              count +
              (Array.isArray(content)
                ? content.filter((block) => block.type === 'image').length
                : 0)
            );
          }, 0);
          const queued =
            (context as typeof context & { [PENDING_IMAGE_COUNT]?: () => number })[
              PENDING_IMAGE_COUNT
            ]?.() ?? 0;
          imageLimit = Math.max(0, Math.min(maxImages, limits.maxPerRequest - existing - queued));
          omitted += images.splice(imageLimit).length;
        }
        for (const { image, note } of images) {
          content.push(image);
          if (note) content.push({ type: 'text', text: '\n' + note });
        }
        if (omitted)
          content.push({
            type: 'text',
            text: !supportsImages
              ? '\nImages omitted because the current model does not support image input.'
              : imageLimit
                ? `\nOmitted ${omitted} image(s) after the first ${imageLimit}. A run_code result can include up to ${imageLimit} images here.`
                : `\nOmitted ${omitted} image(s) because the current request has no remaining image capacity.`,
          });
        const counts = { ok: 0, error: 0, unfinished: 0, queued: scheduler.waiting };
        for (const call of calls) counts[call.status]++;
        return {
          content,
          details: {
            previews,
            ...(todos.result && { todoResult: todos.result }),
            ...(siteDeployments.length && { siteDeployments }),
            ...(savedOutputs.length && { savedOutputs: [...savedOutputs] }),
            ...(executionFacts.size && { executionFacts: Object.fromEntries(executionFacts) }),
            ...(connectorSchemas.size && { connectorSchemas: [...connectorSchemas.values()] }),
            ...(errorCode && { errorCode }),
            ...(isError && (calls.length || scheduler.waiting) ? { callCounts: counts } : {}),
          },
          isError,
        };
      };
      const executeChild = async (request: ChildRequest) => {
        const { requestId, name, args: json } = request;
        report.request(json);
        const respond = (text: string, failed: boolean) => {
          scheduler.deliver(requestId, () => worker.postMessage({ requestId, text }));
          report.result(text, failed);
        };
        const refuse = (code: string, message: string) => {
          report.refuse(code === 'PTC_INVALID_ARGUMENTS');
          respond(
            JSON.stringify({
              status: 'failed',
              isError: true,
              data: null,
              truncation: { truncated: 'unknown' },
              error: { code, message, toolName: name, toolCallId: 'ptc-' + requestId },
            }),
            true,
          );
        };
        let args;
        try {
          args = JSON.parse(json);
        } catch {
          return refuse('PTC_INVALID_ARGUMENTS', 'Expected valid JSON tool arguments.');
        }
        if (!names.includes(name) && !disclosure.loaded.has(name))
          return refuse(
            'PTC_TOOL_NOT_LOADED',
            'Not loaded. Call tools.' + TOOL_SEARCH_TOOL + ' with its name first.',
          );
        if (!args || typeof args !== 'object' || Array.isArray(args))
          return refuse('PTC_INVALID_ARGUMENTS', 'Expected a tool argument object.');
        if (!inspectArguments(args).valid)
          return refuse('PTC_INVALID_ARGUMENTS', 'Tool arguments exceed the JSON limits.');
        const declared = context.tools.find((tool) => tool.name === name);
        if (declared && name.startsWith('mcp_')) {
          const checked = repairRuntimeToolInput(declared.parameters, args);
          if (
            checked.validation.valid &&
            checked.value !== args &&
            inspectArguments(checked.value).valid
          ) {
            args = checked.value;
            report.repair();
          }
        }
        scheduler.markDispatched(request);
        const index = calls.length;
        const bytes = Buffer.byteLength(json);
        calls.push({
          id: `${id}/${index + 1}`,
          name,
          ...(bytes <= 8192 ? { arguments: args } : { argumentsBytes: bytes }),
          status: 'unfinished',
        });
        update();
        const { result, isError, toolCall, durationMs } = await withDeadline(limit, () =>
          taskReads.run(() =>
            todos.run(() => context.executeTool(name, args, { signal: cancellation })),
          ),
        );
        cancellation.throwIfAborted();
        const text = result.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('\n');
        if (result.terminate) {
          terminate = true;
          stop.abort(new Error(text));
          return;
        }
        const blocks = result.content.filter((block) => block.type === 'image');
        let structured = result.structuredContent;
        const first = blocks[0];
        if (first) {
          const note = name === 'read' ? text.split('\n').slice(1).join('\n') : undefined;
          for (const image of blocks) images.push({ index, image, note });
          images.sort((a, b) => a.index - b.index);
          omitted += images.splice(maxImages).length;
          if (!isError && (name === 'read' || (!text && structured === undefined)))
            structured = { type: first.type, mimeType: first.mimeType, note: text };
        }
        const value = !isError && structured !== undefined ? JSON.stringify(structured) : text;
        const accompanyingText =
          result.structuredContent === undefined
            ? ''
            : result.content
                .flatMap((block) =>
                  block.type === 'text' && block.text !== value ? [block.text] : [],
                )
                .join('\n');
        calls[index] = {
          ...calls[index]!,
          id: toolCall.id,
          status: isError ? 'error' : 'ok',
          durationMs,
          ...(isError && { error: new Redactor({ strict: true }).text(text, 500) }),
        };
        const facts = toolFacts(name, result.details);
        if (!isError && name === 'todo_write') {
          const written = readTodoResult(result.details);
          if (written) todos.result = { ...written, source: toolCall.id };
        }
        if (facts) executionFacts.set(toolCall.id, facts);
        if (!isError && name === TOOL_SEARCH_TOOL) {
          for (const record of connectorRecords(result.details)) {
            connectorSchemas.delete(record.name);
            connectorSchemas.set(record.name, record);
          }
        }
        let data: unknown = structured;

        if (structured === undefined) {
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }
        }
        const details = result.details && typeof result.details === 'object' ? result.details : {};
        if (
          name === SITE_DEPLOY_TOOL &&
          !isError &&
          'siteDeployments' in details &&
          Array.isArray(details.siteDeployments)
        )
          siteDeployments.push(...details.siteDeployments);
        const nestedError =
          'error' in details && details.error && typeof details.error === 'object'
            ? details.error
            : undefined;
        const code =
          'errorCode' in details
            ? details.errorCode
            : nestedError && 'code' in nestedError
              ? nestedError.code
              : undefined;
        const reply = JSON.stringify({
          status: isError ? 'failed' : 'success',
          isError,
          data,
          ...(accompanyingText && { text: accompanyingText }),
          truncation: programTruncation(name, data, details, args),
          error: isError
            ? {
                code: typeof code === 'string' ? code : 'PTC_TOOL_FAILED',
                message: text,
                toolName: name,
                toolCallId: toolCall.id,
              }
            : null,
        });
        const delivery = await deliverProgramResult(session, cancellation, reply, {
          name,
          id: toolCall.id,
          isError,
          code,
        });
        cancellation.throwIfAborted();
        if (delivery.saved) savedOutputs.push(delivery.saved);
        previews[toolCall.id] =
          delivery.preview ?? (await programOutput(text || value, name, toolCall.id));
        cancellation.throwIfAborted();
        update();
        respond(delivery.text, isError);
      };
      try {
        for await (const [raw] of on(worker, 'message', {
          signal: cancellation,
          close: ['exit'],
        })) {
          cancellation.throwIfAborted();
          const message = protocol.decode(raw, (requestId) => scheduler.submitted(requestId));
          if ('text' in message) {
            if (message.unawaited) {
              const { pending, unsent } = message.unawaited;
              const queued = scheduler.pending;
              const started = scheduler.startedCalls(pending);
              report.stop('unawaited', scheduler);
              const code = 'PTC_UNAWAITED_CALLS';
              return finish(
                JSON.stringify({
                  code,
                  message:
                    message.text.slice(0, 4096) +
                    ' Unsent and queued calls did not run. Check effects of started calls before retrying.',
                  unsent,
                  queued,
                  started,
                }),
                true,
                code,
              );
            }
            if (!message.isError && scheduler.incomplete) throw new ProgramProtocolError('pending');
            const output = await programOutput(message.text);
            cancellation.throwIfAborted();
            if (!message.isError) {
              if (!message.saved) throw new ProgramProtocolError('storage');
              storage.commit(saved, message.saved, message.reads ?? 'all', () =>
                taskReads.commit(),
              );
            }
            report.stop(message.isError ? 'failed' : 'completed', scheduler);
            return finish(
              output,
              message.isError,
              message.isError ? 'PTC_PROGRAM_FAILED' : undefined,
            );
          }
          report.batch();
          scheduler.submit(message.calls);
        }
        report.stop('exit', scheduler);
        return finish('QuickJS worker stopped unexpectedly.', true, 'PTC_WORKER_EXIT');
      } catch (error) {
        if (error instanceof ProgramStorageConflict) {
          report.stop('failed', scheduler);
          return finish(error.message, true, 'PTC_STORAGE_CONFLICT');
        }
        if (error instanceof ProgramProtocolError) {
          report.stop('protocol', scheduler);
          return finish(error.message, true, 'PTC_WORKER_PROTOCOL');
        }
        report.stop(
          timeoutOf(limit.signal, 'RUN_CODE_TIMEOUT')
            ? 'timeout'
            : signal?.aborted
              ? 'cancelled'
              : terminate
                ? 'terminated'
                : 'failed',
          scheduler,
        );
        if (timeoutOf(limit.signal, 'RUN_CODE_TIMEOUT'))
          return finish(timeoutResult().content[0]!.text, true, 'RUN_CODE_TIMEOUT');
        signal?.throwIfAborted();
        const reason = stop.signal.reason ?? error;
        return {
          ...finish(reason instanceof Error ? reason.message : String(reason), true),
          terminate,
        };
      } finally {
        scheduler.close();
        stop.abort();
        try {
          await worker.terminate();
        } finally {
          const drained = await scheduler.drain(500);
          report.publish(drained);
        }
      }
    },
  };
}
