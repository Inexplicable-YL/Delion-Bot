import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  executionIssue,
  programFacts,
  toolFacts,
  type ExecutionIssue,
} from '../tools/execution-facts';
import { incompleteProgram } from './program-history';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
export function resultIssues(message: Result) {
  const reasons = new Set<ExecutionIssue>();
  const direct = executionIssue(message.toolName, toolFacts(message.toolName, message.details));
  if (direct) reasons.add(direct);
  if (message.isError) reasons.add('tool_error');
  let childIssues = 0;
  let firstCallOffset: number | undefined;
  if (message.toolName === 'run_code' && message.nestedCalls) {
    if (incompleteProgram(message)) reasons.add('incomplete_program');
    const nested = programFacts(message.details);
    for (const [index, call] of message.nestedCalls.calls.entries()) {
      const problem = executionIssue(call.name, nested?.[call.id]);
      if (!problem && call.status === 'ok') continue;
      if (problem) reasons.add(problem);
      if (call.status === 'unfinished') reasons.add('unfinished_call');
      if (call.status === 'error') reasons.add('tool_error');
      firstCallOffset ??= index;
      childIssues++;
    }
  }
  if (!reasons.size) return;
  return {
    issues: [...reasons],
    ...(firstCallOffset !== undefined && { childIssues, firstCallOffset }),
  };
}
