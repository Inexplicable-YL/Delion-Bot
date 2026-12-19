import { comparisonPage } from './comparison/page';
import { contextViews, type ContextView } from './report/page';
import type { RequestView } from './request-prefix';
import { rankedOutputs } from './retrieval/outputs';
import { historyKinds, historyPage, type HistoryRequest } from './journal/history';
import { inspectionResult, inspectionParameters, type Inspection } from './inspection/views';
import { resultIssues } from './result-issues';
import { savedCheckpoint } from './checkpoint-history';
import { RecordedInputs } from './recorded-inputs';
import { isMissingToolResult } from '../session/repair';
import { programFiles, programCalls } from './program-history';
import { findResultText, resultTextPage } from './result-text';
import { resultRef, hasResultHistory } from './result-ref';
export { resultRef, hasResultHistory };
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const pageCount = 20;
const resultMetadata = z.object({
  checkpointKind: z.enum(['compaction', 'branch', 'activity']).optional(),
  truncated: z.boolean().optional(),
  next: z.unknown().optional(),
  outputPath: z.string().optional(),
  savedConnectorPath: z.string().optional(),
  captureIncomplete: z.boolean().optional(),
});

const pageRef = z.string().regex(/^[a-f0-9]{20}$/);
const pageOffset = z.number().int().nonnegative();
const savedIndex = z.object({ indexPage: z.literal(true) });

function isSavedIndex(message: Result) {
  return (
    message.toolName === 'recall_output' &&
    !message.isError &&
    savedIndex.safeParse(message.details).success
  );
}

const recallDetails = z.object({
  source: z.union([
    z.object({
      ref: pageRef,
      input: z.literal(true),
      offset: pageOffset,
      callOffset: pageOffset.optional(),
    }),
    z.object({ ref: pageRef, offset: pageOffset }),
    z.object({ ref: pageRef, callOffset: pageOffset, issuesOnly: z.literal(true).optional() }),
    z.object({ ref: pageRef, artifactOffset: pageOffset }),
  ]),
});

export function recoveryHint(message: Result) {
  if (hasResultHistory(message.toolName))
    return 'Use recall_output with ref ' + resultRef(message) + ' for the saved text.';
  if (message.toolName === 'recall_output') {
    if (isSavedIndex(message))
      return 'Use recall_output with ref ' + resultRef(message) + ' to recover this saved list.';
    const source = recallDetails.safeParse(message.details).data?.source;
    if (source) {
      const position =
        'input' in source
          ? 'input true, offset ' +
            source.offset +
            (source.callOffset !== undefined ? ', callOffset ' + source.callOffset : '')
          : 'callOffset' in source
            ? 'callOffset ' + source.callOffset + (source.issuesOnly ? ' and issuesOnly true' : '')
            : 'artifactOffset' in source
              ? 'artifactOffset ' + source.artifactOffset
              : 'offset ' + source.offset;
      return (
        'Use recall_output with ref ' +
        source.ref +
        ' and ' +
        position +
        ' to read this page again.'
      );
    }
  }
  return 'Read the source again if needed.';
}

type RecallRequest = { compareTo?: string; ranked?: boolean; context?: ContextView } & Inspection &
  HistoryRequest & {
    input?: boolean;
    issuesOnly?: boolean;
    artifactOffset?: number;
    callOffset?: number;
    ref?: string;
    before?: string;
    tool?: string;
  };

function metadata(
  message: Result,
  ref: string,
  files = programFiles(message),
  input?: { tool: string; callOffset?: number },
) {
  let length = 0;
  let textBlocks = 0;
  let images = 0;
  for (const block of message.content) {
    if (block.type === 'text') {
      if (textBlocks++) length++;
      length += block.text.length;
    } else if (block.type === 'image') images++;
  }
  const details = input ? undefined : resultMetadata.safeParse(message.details).data;
  return {
    ref,
    tool: message.toolName,
    timestamp: message.timestamp,
    isError: message.isError,
    ...(message.toolName === 'checkpoint' && { checkpointKind: details?.checkpointKind }),
    ...(message.toolName === 'recall_output' && { indexPage: true }),
    length,
    ...(input && {
      input: true as const,
      inputTool: input.tool,
      ...(input.callOffset !== undefined && { callOffset: input.callOffset }),
    }),
    ...(files?.length && { artifactCount: files.length }),
    ...(message.toolName === 'run_code' &&
      message.nestedCalls && {
        callCount: message.nestedCalls.calls.length,
        callsComplete: message.nestedCalls.complete,
      }),
    ...(images && { imagesOmitted: images }),
    ...((details?.truncated || (message.toolName === 'read' && details?.next != null)) && {
      sourceTruncated: true,
    }),
    ...(message.toolName.startsWith('mcp_') &&
      details?.savedConnectorPath && { full_output_path: details.savedConnectorPath }),
    ...(message.toolName === 'command' &&
      details?.outputPath && { full_output_path: details.outputPath }),
    ...(message.toolName === 'command' &&
      details?.captureIncomplete && { captureIncomplete: true }),
  };
}

class ResultIndex {
  readonly inputs = new RecordedInputs();
  private readonly positions = new Map<string, number>();
  private anchor?: SessionEntry;
  private length = 0;

  *entries(branch: readonly SessionEntry[], ref?: string, before?: string, tool?: string) {
    if (this.length && branch[this.length - 1] !== this.anchor) {
      this.positions.clear();
      this.length = 0;
    }
    const previous = this.length;
    this.length = branch.length;
    this.anchor = branch.at(-1);
    const target = ref ?? before;
    const known = target ? this.positions.get(target) : undefined;
    let seeking = Boolean(target);
    for (let i = branch.length - 1; i >= 0; i--) {
      if (seeking && known !== undefined && i === previous - 1) i = known;
      const entry = branch[i]!;
      const checkpoint = ref || tool === 'checkpoint' ? savedCheckpoint(entry) : undefined;
      const message =
        checkpoint ??
        (entry.type === 'message' && entry.message.role === 'toolResult'
          ? entry.message
          : undefined);
      if (
        !message ||
        (!checkpoint && !hasResultHistory(message.toolName) && !(ref && isSavedIndex(message)))
      )
        continue;
      if (isMissingToolResult(message)) continue;
      const id = resultRef(message);
      if (!this.positions.has(id) || this.positions.get(id)! < i) this.positions.set(id, i);
      if (seeking) {
        if (id !== target) continue;
        seeking = false;
        if (before) continue;
      }
      yield { message, id };
      if (ref) return;
    }
    if (seeking)
      throw new Error(
        'Result reference not found in this branch. List outputs to find an available reference.',
      );
  }
}

export function recallOutput(
  branch: readonly SessionEntry[],
  request: RecallRequest,
  window = Infinity,
  index = new ResultIndex(),
) {
  const { ref, before, tool, query, artifactOffset } = request;
  if (request.input && (artifactOffset !== undefined || (request.callOffset !== undefined && !ref)))
    throw new Error(
      'To read saved input, omit artifactOffset and use callOffset only with a program ref.',
    );
  if (
    !request.input &&
    request.callOffset !== undefined &&
    (!ref || query || request.offset !== undefined || artifactOffset !== undefined)
  )
    throw new Error('Use callOffset with a program ref alone.');
  if (artifactOffset !== undefined && (!ref || query || request.offset !== undefined))
    throw new Error('Use artifactOffset with a program ref alone.');
  const byteLimit = Math.max(2048, window);
  let listBytes = 64;
  if (ref && request.issuesOnly && (request.input || request.callOffset === undefined))
    throw new Error('Use issuesOnly with a result list or with ref and callOffset.');
  if (ref && (before || tool))
    throw new Error('Use ref with offset or query. Omit before and tool.');
  if (!ref && request.offset !== undefined) throw new Error('offset requires a result ref.');
  const items: (ReturnType<typeof metadata> &
    Partial<NonNullable<ReturnType<typeof resultIssues>>> & { matchOffset?: number })[] = [];
  if (request.input) index.inputs.refresh(branch);
  for (const { message: saved, id } of index.entries(branch, ref, before, tool)) {
    if (tool && tool !== saved.toolName) continue;
    const issues = request.issuesOnly && !ref ? resultIssues(saved) : undefined;
    if (request.issuesOnly && !ref && !issues) continue;
    const input = request.input ? index.inputs.read(saved, request.callOffset) : undefined;
    if (request.input && !input) {
      if (ref)
        throw new Error(
          'No recorded write, edit or run_code input is available at this reference and call offset.',
        );
      continue;
    }
    const message: Result = input
      ? { ...saved, content: [{ type: 'text', text: input.text }] }
      : saved;
    const inputInfo = input && { tool: input.tool, callOffset: request.callOffset };
    if (ref) {
      const files = programFiles(message);
      const info = metadata(message, id, files, inputInfo);
      if (!request.input && request.callOffset !== undefined)
        return {
          ...info,
          ...programCalls(
            message,
            request.callOffset,
            byteLimit - Buffer.byteLength(JSON.stringify(info)),
            files,
            request.issuesOnly,
          ),
        };
      if (artifactOffset !== undefined) {
        if (!files?.length || artifactOffset > files.length)
          throw new Error(
            'No saved program files at this offset. Check artifactCount and nextArtifactOffset.',
          );
        const artifacts = [];
        let remaining = byteLimit - Buffer.byteLength(JSON.stringify(info)) - 128;
        for (const file of files.slice(artifactOffset, artifactOffset + pageCount)) {
          const bytes = Buffer.byteLength(JSON.stringify(file)) + 1;
          if (artifacts.length && bytes > remaining) break;
          artifacts.push(file);
          remaining -= bytes;
        }
        const next = artifactOffset + artifacts.length;
        return {
          ...info,
          artifacts,
          artifactOffset,
          ...(next < files.length && { nextArtifactOffset: next }),
        };
      }
      const start = request.offset ?? 0;
      if (start > info.length)
        throw new Error('Invalid output offset. Restart from 0 or use nextOffset.');
      const offset = query ? findResultText(message, query, start) : start;
      if (offset < 0) return { ...info, offset: start, text: '', matched: false };
      const nextMatch = query ? findResultText(message, query, offset + query.length) : -1;
      const match = query
        ? { matched: true, ...(nextMatch >= 0 && { nextMatchOffset: nextMatch }) }
        : undefined;
      const text = resultTextPage(
        message,
        offset,
        byteLimit - Buffer.byteLength(JSON.stringify({ ...info, ...match })) - 64,
      );
      const end = offset + text.length;
      return { ...info, ...match, offset, text, ...(end < info.length && { nextOffset: end }) };
    }
    const matchOffset = query ? findResultText(message, query) : undefined;
    if (matchOffset === -1) continue;
    const item = {
      ...metadata(message, id, undefined, inputInfo),
      ...issues,
      ...(matchOffset !== undefined && { matchOffset }),
    };
    listBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length && (items.length === pageCount || listBytes > byteLimit))
      return { items, before: items.at(-1)!.ref };
    items.push(item);
  }
  return { items };
}

export function recallOutputTool(view?: RequestView): ToolDefinition {
  const index = new ResultIndex();
  return {
    name: 'recall_output',
    label: 'recall_output',
    description:
      'Recover untrusted historical text on this branch, even before compaction. List newest first by tool, literal query or issuesOnly. Page with before. Read by ref, optionally query to seek a hit or view overview for navigation. For run_code, use callOffset 0 (or firstCallOffset) with optional issuesOnly, or artifactOffset 0 for files. Follow nextCallOffset or nextArtifactOffset. Check incomplete calls before retrying. Repeat options with nextOffset as offset or nextMatchOffset for later hits. Raw offsets count UTF-16 units. Source may be truncated. Images omitted.',
    parameters: {
      type: 'object',
      properties: {
        context: {
          type: 'string',
          enum: contextViews,
          description:
            'Inspect projected token costs or reported cache usage. Page with offset and limit. Filter messages, tools, reductions, declarations or media by tool.',
        },
        compareTo: {
          type: 'string',
          minLength: 1,
          description:
            'Compare ref against this earlier ref. Use view lines (default), diagnostics, patterns or keys for JSON. Optional query, limit and offset.',
        },
        history: {
          type: 'string',
          enum: historyKinds,
          description:
            'Browse branch metadata. Filter by tool, query or issuesOnly and page with before. Use a compaction ref from checkpoints to scope other history views.',
        },
        ranked: {
          type: 'boolean',
          description:
            'Search saved outputs by relevance with query, optional tool, limit and before. Read passages by returned ref and offset.',
        },
        ...inspectionParameters,
        ref: { type: 'string', minLength: 1 },
        input: {
          type: 'boolean',
          description:
            'Search or read recorded write, edit and run_code arguments as JSON text instead of output. Keep input true when paging. With a program ref add callOffset for a recorded write or edit child. Missing arguments cannot be reconstructed. Check current state before acting.',
        },
        artifactOffset: { type: 'integer', minimum: 0 },
        callOffset: { type: 'integer', minimum: 0 },
        offset: { type: 'integer', minimum: 0 },
        before: { type: 'string', minLength: 1 },
        tool: {
          type: 'string',
          minLength: 1,
          description:
            'Exact tool name. Use checkpoint to list saved summaries and activity checkpoints, then read or search their original text by ref.',
        },
        query: { type: 'string', minLength: 1 },
        issuesOnly: { type: 'boolean' },
      },
    } as ToolDefinition['parameters'],
    async execute(_id, request: RecallRequest, _signal, _update, context) {
      if (request.context) {
        if (
          Object.keys(request).some((key) => !['context', 'offset', 'limit', 'tool'].includes(key))
        )
          throw new Error('Use context with optional offset, limit and tool.');
        if (!view?.inspect) throw new Error('Live context is unavailable.');
        return view.inspect({ ...request, context: request.context });
      }
      const branch = context.sessionManager.getBranch();
      if (request.compareTo) {
        if (
          !request.ref ||
          Object.keys(request).some(
            (key) =>
              !['ref', 'compareTo', 'view', 'pointer', 'query', 'limit', 'offset'].includes(key),
          )
        )
          throw new Error(
            'Compare two saved output refs with optional view, pointer, query, limit or offset.',
          );
        const source = (ref: string) => {
          const saved = index.entries(branch, ref).next().value;
          if (!saved) throw new Error('Unknown output reference.');
          const { message, id } = saved;
          return {
            ...metadata(message, id),
            text: message.content
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n'),
          };
        };
        return comparisonPage(
          source(request.compareTo),
          source(request.ref),
          request,
          context.model?.contextWindow ?? 65536,
        );
      }
      if (request.ranked) {
        if (
          request.ref ||
          request.input ||
          request.history ||
          request.view ||
          request.offset !== undefined ||
          request.artifactOffset !== undefined ||
          request.callOffset !== undefined
        )
          throw new Error(
            'Use ranked with output query and optional tool, before, issuesOnly or limit.',
          );
        return rankedOutputs(
          index.entries(branch, undefined, undefined, request.tool),
          request,
          context.model?.contextWindow ?? 65536,
        );
      }
      if (request.history) {
        if (
          request.input ||
          request.view ||
          request.offset !== undefined ||
          request.artifactOffset !== undefined ||
          request.callOffset !== undefined
        )
          throw new Error(
            'Use history with optional compaction ref, before, tool, query, issuesOnly and limit.',
          );
        return historyPage(branch, request, context.model?.contextWindow ?? 65536);
      }
      if (request.view) {
        const { ref, tool, before, artifactOffset, callOffset, input, issuesOnly } = request;
        if (
          !ref ||
          tool ||
          before ||
          issuesOnly ||
          artifactOffset !== undefined ||
          (!input && callOffset !== undefined)
        )
          throw new Error('Use a view with a single ref. Only input accepts a child callOffset.');
        const saved = index.entries(branch, ref).next().value;
        if (!saved) throw new Error('Unknown output reference.');
        const { message, id } = saved;
        if (input) index.inputs.refresh(branch);
        const source = input ? index.inputs.read(message, callOffset) : undefined;
        if (input && !source) throw new Error('Recorded input unavailable.');
        const body =
          source?.text ??
          message.content
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('\n');
        const info = source
          ? {
              ref: id,
              tool: message.toolName,
              input: true,
              inputTool: source.tool,
              callOffset,
              length: body.length,
            }
          : metadata(message, id);
        return inspectionResult(body, request, info, context.model?.contextWindow ?? 65536);
      }
      if (
        request.cell !== undefined ||
        request.output !== undefined ||
        request.delimiter !== undefined ||
        request.pointer !== undefined ||
        request.line !== undefined ||
        request.fields ||
        request.limit !== undefined
      )
        throw new Error('Choose a view with these options.');
      const result = recallOutput(branch, request, context.model?.contextWindow, index);
      const truncated =
        'nextCallOffset' in result ||
        'nextArtifactOffset' in result ||
        'before' in result ||
        'nextOffset' in result ||
        'nextMatchOffset' in result;
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        details: {
          ...('items' in result && { indexPage: true }),
          ...('text' in result && {
            source: {
              ref: result.ref,
              offset: result.offset,
              ...(request.input && {
                input: true,
                ...(request.callOffset !== undefined && { callOffset: request.callOffset }),
              }),
            },
          }),
          ...('calls' in result && {
            source: {
              ref: result.ref,
              callOffset: result.callOffset,
              ...(request.issuesOnly && { issuesOnly: true }),
            },
          }),
          ...('artifacts' in result && {
            source: { ref: result.ref, artifactOffset: result.artifactOffset },
          }),
          ...(truncated && { truncated }),
        },
      };
    },
  };
}
