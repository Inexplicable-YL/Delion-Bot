import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { programFacts } from '../tools/execution-facts';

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

export function programCalls(
  message: Result,
  offset: number,
  byteLimit: number,
  files: ReturnType<typeof programFiles>,
) {
  const nested = message.nestedCalls;
  if (message.toolName !== 'run_code' || !nested || offset > nested.calls.length)
    throw new Error('No recorded child calls at this offset. Check callCount and nextCallOffset.');
  const facts = programFacts(message.details);
  const calls = [];
  let remaining = byteLimit - 128;
  for (const call of nested.calls.slice(offset, offset + 20)) {
    const observed = facts?.[call.id];
    const artifact =
      files?.findIndex((file) => file.callId === call.id && file.tool === call.name) ?? -1;
    const row = {
      callId: call.id,
      tool: call.name,
      status: call.status,
      ...(call.name === 'command' && observed?.command && { command: observed.command }),
      ...((call.name === 'task' || call.name === 'task_output' || call.name === 'task_list') &&
        observed?.task && { task: observed.task }),
      ...(artifact >= 0 && { artifactOffset: artifact }),
    };
    const cost = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (calls.length && cost > remaining) break;
    calls.push(row);
    remaining -= cost;
  }
  const next = offset + calls.length;
  return {
    calls,
    callOffset: offset,
    complete: nested.complete,
    ...(next < nested.calls.length && { nextCallOffset: next }),
  };
}
