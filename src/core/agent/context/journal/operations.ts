import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { ToolBatch, isMissingToolResult } from '../../session/repair';
import { splitMeta } from '../../session/message-input';
import { hasResultHistory, resultRef } from '../result-ref';
import { programFiles } from '../program-history';
import { hasInputHistory } from '../recorded-inputs';
import {
  TASK_NOTICE,
  executionIssue,
  noticeFacts,
  programFacts,
  toolFacts,
  type ExecutionFacts,
  type ExecutionIssue,
} from '../../tools/execution-facts';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;

export interface Operation {
  id: string;
  turn?: string;
  timestamp: number;
  tool: string;
  ref?: string;
  callOffset?: number;
  recordedInput?: boolean;
  args?: Record<string, unknown>;
  issue?: ExecutionIssue;
  facts?: ExecutionFacts;
  result?: Result;
  files?: ReturnType<typeof programFiles>;
  artifactOffset?: number;
  status: 'ok' | 'error' | 'unfinished' | 'unknown';
}

function* results(
  result: Result,
  args: Record<string, unknown> | undefined,
  identity: { id: string; turn?: string },
): Generator<Operation> {
  const { timestamp, toolName: tool } = result;
  if (isMissingToolResult(result)) {
    yield { ...identity, timestamp, tool, args, status: 'unknown', issue: 'unfinished_call' };
    return;
  }
  const ref = hasResultHistory(tool) ? resultRef(result) : undefined;
  const files = programFiles(result);
  const facts = toolFacts(tool, result.details);
  const status = result.isError ? 'error' : 'ok';
  const issue = executionIssue(tool, facts) ?? (result.isError ? 'tool_error' : undefined);
  const nested = tool === 'run_code' ? result.nestedCalls : undefined;
  yield {
    ...identity,
    timestamp,
    tool,
    ref,
    result,
    args,
    files,
    status,
    facts,
    recordedInput: !!args && hasInputHistory(tool),
    issue: nested && !nested.complete ? 'incomplete_program' : issue,
  };
  if (!nested) return;
  const observed = programFacts(result.details);
  for (const [callOffset, call] of nested.calls.entries()) {
    const facts = observed?.[call.id];
    const artifactOffset =
      files?.findIndex((file) => file.callId === call.id && file.tool === call.name) ?? -1;
    const issue =
      executionIssue(call.name, facts) ??
      (call.status === 'unfinished'
        ? 'unfinished_call'
        : call.status === 'error'
          ? 'tool_error'
          : undefined);
    yield {
      ...identity,
      id: identity.id + '/' + callOffset,
      tool: call.name,
      args: call.arguments,
      status: call.status,
      timestamp,
      ref,
      callOffset,
      issue,
      facts,
      recordedInput: !!args && !!call.arguments && hasInputHistory(call.name),
      ...(artifactOffset >= 0 && { artifactOffset }),
    };
  }
}

export function userTurn(message: Extract<AgentMessage, { role: 'user' }>) {
  const body =
    typeof message.content === 'string'
      ? message.content
      : message.content.find((block) => block.type === 'text')?.text;
  return splitMeta(body ?? '').meta.turnId;
}

export function* branchOperations(branch: readonly SessionEntry[]): Generator<Operation> {
  const edited = new Set<string>();
  for (const entry of branch) if (entry.type === 'context_edit') edited.add(entry.targetId);
  let turn: string | undefined;
  let batch: ToolBatch | undefined;
  for (const entry of branch) {
    if (edited.has(entry.id) || entry.type === 'context_edit' || entry.type === 'branch_summary') {
      turn = undefined;
      batch = undefined;
      continue;
    }
    if (entry.type === 'compaction') {
      batch = undefined;
      continue;
    }
    if (entry.type === 'custom_message' && entry.customType === TASK_NOTICE) {
      const task = noticeFacts(entry.details);
      if (task) {
        const facts = { task };
        yield {
          id: entry.id,
          turn,
          timestamp: Date.parse(entry.timestamp),
          facts,
          tool: 'task_output',
          status: 'ok',
          issue: executionIssue('task_output', facts),
        };
      }
      continue;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'user') {
      turn = userTurn(message);
      batch = undefined;
      continue;
    }
    if (message.role === 'assistant') {
      batch = new ToolBatch(message);
      continue;
    }
    if (message.role !== 'toolResult') continue;
    const call = batch?.pending.get(message.toolCallId);
    const args = call && batch?.accept(message) ? call.arguments : undefined;
    yield* results(message, args, { id: entry.id, turn });
  }
}

export function* messageOperations(messages: readonly AgentMessage[]): Generator<Operation> {
  let batch: ToolBatch | undefined;
  let turn: string | undefined;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'assistant') {
      batch = new ToolBatch(message);
    } else if (message.role === 'user') {
      turn = userTurn(message);
      batch = undefined;
    } else if (message.role === 'toolResult') {
      const call = batch?.pending.get(message.toolCallId);
      const args = call && batch?.accept(message) ? call.arguments : undefined;
      yield* results(message, args, { id: String(index), turn });
    } else if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      batch = undefined;
      turn = undefined;
    }
  }
}
