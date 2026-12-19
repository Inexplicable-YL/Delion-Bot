import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { resultRef, hasResultHistory } from './result-ref';
import { programFiles } from './program-history';
import { savedCheckpoint } from './checkpoint-history';
import { RecordedInputs } from './recorded-inputs';
import { isMissingToolResult } from '../session/repair';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const resultMetadata = z.object({
  checkpointKind: z.enum(['compaction', 'branch', 'activity']).optional(),
  truncated: z.boolean().optional(),
  next: z.unknown().optional(),
  outputPath: z.string().optional(),
  savedConnectorPath: z.string().optional(),
  captureIncomplete: z.boolean().optional(),
});

const savedIndex = z.object({ indexPage: z.literal(true) });

export function isSavedIndex(message: Result) {
  return (
    message.toolName === 'recall_output' &&
    !message.isError &&
    savedIndex.safeParse(message.details).success
  );
}

export function metadata(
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

export class ResultIndex {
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
