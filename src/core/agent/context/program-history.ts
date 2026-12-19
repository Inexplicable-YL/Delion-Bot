import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { programFacts, executionIssue } from '../tools/execution-facts';
import { hasInputHistory } from './recorded-inputs';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const savedFiles = z.object({
  savedOutputs: z.array(
    z.object({
      path: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      kind: z.enum(['display', 'return', 'envelope']),
      tool: z.string().optional(),
      callId: z.string().optional(),
    }),
  ),
});
export function programFiles(message: Result) {
  return message.toolName === 'run_code'
    ? savedFiles.safeParse(message.details).data?.savedOutputs
    : undefined;
}

export function incompleteProgram(message: Result) {
  return message.toolName === 'run_code' && message.nestedCalls?.complete === false;
}

export function programCalls(
  message: Result,
  offset: number,
  byteLimit: number,
  files: ReturnType<typeof programFiles>,
  issuesOnly = false,
) {
  const nested = message.nestedCalls;
  if (message.toolName !== 'run_code' || !nested || offset > nested.calls.length)
    throw new Error('No recorded child calls at this offset. Check callCount and nextCallOffset.');
  const facts = programFacts(message.details);
  const calls = [];
  let remaining = byteLimit - 128;
  let nextCallOffset: number | undefined;
  for (let index = offset; index < nested.calls.length; index++) {
    const call = nested.calls[index]!;
    const observed = facts?.[call.id];
    const issue = executionIssue(call.name, observed);
    if (issuesOnly && call.status === 'ok' && !issue) continue;
    if (calls.length === 20) {
      nextCallOffset = index;
      break;
    }
    const artifact =
      files?.findIndex((file) => file.callId === call.id && file.tool === call.name) ?? -1;
    const path = call.arguments?.path;
    const file =
      (call.name === 'read' ||
        call.name === 'edit' ||
        call.name === 'write' ||
        call.name === 'delete' ||
        call.name === 'mkdir') &&
      typeof path === 'string';
    const pathOmitted = file && Buffer.byteLength(JSON.stringify(path)) > 768;
    const row = {
      callOffset: index,
      ...(issue && { issue }),
      callId: call.id,
      ...(hasInputHistory(call.name) && {
        inputAvailable: Boolean(call.arguments),
        ...(call.argumentsBytes !== undefined && { argumentsBytes: call.argumentsBytes }),
      }),
      ...(file && !pathOmitted && { path }),
      ...(pathOmitted && { pathOmitted }),
      tool: call.name,
      status: call.status,
      ...(call.name === 'command' && observed?.command && { command: observed.command }),
      ...((call.name === 'task' || call.name === 'task_output' || call.name === 'task_list') &&
        observed?.task && { task: observed.task }),
      ...(artifact >= 0 && { artifactOffset: artifact }),
    };
    const cost = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (calls.length && cost > remaining) {
      nextCallOffset = index;
      break;
    }
    calls.push(row);
    remaining -= cost;
  }
  return {
    calls,
    callOffset: offset,
    complete: nested.complete,
    ...(issuesOnly && { issuesOnly: true }),
    ...(nextCallOffset !== undefined && { nextCallOffset }),
  };
}
