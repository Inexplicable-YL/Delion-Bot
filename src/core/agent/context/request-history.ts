import { reduceRepeatedOutput } from './repeated-output';
import { fitSchemaWindow } from './schema-window';
import { projectPreviousModel, replayForModel, type ModelIdentity } from './model-switch';
import { resultIssues } from './result-issues';
import { hasInputHistory } from './recorded-inputs';
import { resultRef } from './result-ref';
import { projectCheckpoints } from './checkpoint-window';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { modelInputMessages } from '../session/message-input';
import { replayToolHistory } from '../session/repair';
import { budgetResults } from './result-budget';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Call = Extract<Assistant['content'][number], { type: 'toolCall' }>;

type RecordedCall = {
  assistant: number;
  block: number;
  call: Call;
  bytes: number;
};

function projectedArguments(call: Call, ref: string) {
  const shortened =
    '[Successful input shortened. Use recall_output with input true and ref ' +
    ref +
    '. Verify current state before editing.]';
  const args = call.arguments;
  if (call.name === 'write' && typeof args.content === 'string')
    return { ...args, content: shortened };
  if (call.name === 'run_code' && typeof args.code === 'string')
    return { ...args, code: shortened };
  if (call.name !== 'edit') return;
  if (Array.isArray(args.edits)) {
    return { ...args, edits: [{ oldText: shortened, newText: shortened }] };
  }
  if (typeof args.oldText === 'string' && typeof args.newText === 'string')
    return { ...args, oldText: shortened, newText: shortened };
}

function shortenCompletedCalls(messages: AgentMessage[], window: number) {
  const budget = Math.max(4096, Math.floor(window));
  const target = Math.floor(budget * 0.75);
  const completed: (RecordedCall & { result: Extract<AgentMessage, { role: 'toolResult' }> })[] =
    [];
  const pending = new Map<string, RecordedCall>();
  let cursor = 0;
  let bytes = 0;
  let rewrite = -1;
  let projected: AgentMessage[] | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'assistant') {
      pending.clear();
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
      if (message.content.some((block) => block.type === 'thinking' && block.thinkingSignature))
        continue;
      for (const [block, call] of message.content.entries()) {
        if (call.type !== 'toolCall' || call.thoughtSignature) continue;
        if (!hasInputHistory(call.name)) continue;
        const size = Buffer.byteLength(JSON.stringify(call.arguments));
        if (size < 1024) continue;
        pending.set(call.id, { assistant: index, block, call, bytes: size });
      }
      continue;
    }
    if (message.role !== 'toolResult') continue;
    const recorded = pending.get(message.toolCallId);
    if (!recorded) continue;
    pending.delete(message.toolCallId);
    if (recorded.call.name !== message.toolName || resultIssues(message)) continue;
    completed.push({ ...recorded, result: message });
    bytes += recorded.bytes;
    if (bytes <= budget) continue;
    while (bytes > target && cursor < completed.length) {
      const item = completed[cursor++]!;
      const args = projectedArguments(item.call, resultRef(item.result));
      if (!args) continue;
      const saved = item.bytes - Buffer.byteLength(JSON.stringify(args));
      if (saved <= 0) continue;
      projected ??= messages.slice();
      const previous = projected[item.assistant] as Assistant;
      const copy =
        previous === messages[item.assistant]
          ? { ...previous, content: previous.content.slice() }
          : previous;
      copy.content[item.block] = { ...item.call, arguments: args };
      projected[item.assistant] = copy;
      bytes -= saved;
      rewrite = index;
    }
  }
  return { messages: projected ?? messages, rewrite };
}

export type ProjectionTrace = (stage: string, messages: readonly AgentMessage[]) => void;

export function prepareRequestHistory(
  history: readonly AgentMessage[],
  window: number,
  target?: {
    trace?: ProjectionTrace;
    model: ModelIdentity;
    inputLimit: number;
    estimate: (message: AgentMessage) => number;
  },
) {
  const replay = replayToolHistory(modelInputMessages(history));
  const original = target ? replayForModel(replay, target.model) : replay;
  const trace = target?.trace;
  trace?.('model input', original);
  const checkpoints = projectCheckpoints(original, target?.inputLimit ?? window);
  trace?.('checkpoints', checkpoints);
  const calls = shortenCompletedCalls(checkpoints, window);
  trace?.('completed arguments', calls.messages);
  const repeated = reduceRepeatedOutput(calls.messages);
  trace?.('repeated outputs', repeated);
  const schemas = fitSchemaWindow(repeated, target?.inputLimit ?? window);
  trace?.('tool schemas', schemas.messages);
  const switched = target
    ? projectPreviousModel(schemas.messages, target.model, target.inputLimit, target.estimate)
    : schemas.messages;
  trace?.('model switch', switched);
  const outputs = budgetResults(switched, window);
  trace?.('output budgets', outputs.messages);
  const rewrite = Math.max(calls.rewrite, schemas.rewrite);
  if (rewrite < 0) return outputs;
  const rewrittenAt =
    outputs.rewrittenAt && outputs.messages.lastIndexOf(outputs.rewrittenAt) > rewrite
      ? outputs.rewrittenAt
      : outputs.messages[rewrite];
  return { messages: outputs.messages, rewrittenAt };
}
