import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isMissingToolResult } from '../session/repair';
import { executionIssue, toolFacts } from '../tools/execution-facts';
import { resultIssues } from './result-issues';
import { hasResultHistory, resultRef } from './result-history';
import { textExcerpt } from './result-budget';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Result = Extract<AgentMessage, { role: 'toolResult' }>;

function observation(position: number, name: string, result?: Result) {
  const call = { call: position, tool: name };
  if (!result || isMissingToolResult(result)) return { ...call, outcome: 'unknown' };
  const facts = toolFacts(name, result.details);
  const issue = executionIssue(name, facts);
  const program = name === 'run_code' ? resultIssues(result) : undefined;
  return {
    ...call,
    outcome: program ? 'program_issues' : (issue ?? (result.isError ? 'tool_error' : 'returned')),
    ...program,
    ...(facts?.command && { command: facts.command }),
    ...(facts?.task && { task: facts.task }),
    ...(hasResultHistory(name) && { outputRef: resultRef(result) }),
  };
}

type Observation = ReturnType<typeof observation>;

export function summaryToolBatch(assistant: Assistant, results: Result[]) {
  const calls = assistant.content.filter((block) => block.type === 'toolCall');
  if (!calls.length || assistant.stopReason === 'error' || assistant.stopReason === 'aborted')
    return;
  const matched = new Map<string, Result>();
  const names = new Map(calls.map((call) => [call.id, call.name]));
  for (const result of results) {
    if (names.get(result.toolCallId) !== result.toolName || matched.has(result.toolCallId))
      continue;
    matched.set(result.toolCallId, result);
  }
  const observations: Observation[] = [];
  const messages: AgentMessage[] = [assistant];
  for (const [index, call] of calls.entries()) {
    if (!names.delete(call.id)) continue;
    const result = matched.get(call.id);
    const record = observation(index + 1, call.name, result);
    observations.push(record);
    if (result && calls.length === 1 && record.outcome === 'returned') {
      messages.push(result);
      continue;
    }
    const label = { type: 'text' as const, text: JSON.stringify(record) + '\n' };
    if (result) messages.push({ ...result, content: [label, ...result.content] });
    else
      messages.push({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        isError: true,
        timestamp: assistant.timestamp,
        content: [label],
      });
  }
  return { messages, observations };
}

export function batchExcerpt(
  assistant: Assistant,
  observations: Observation[],
  budget: number,
): Assistant | undefined {
  const issues = observations.filter((item) => item.outcome !== 'returned');
  const header = JSON.stringify({
    toolCalls: observations.length,
    issues: issues.length,
    excerpt: true,
  });
  const lines: { call: number; text: string }[] = [];
  let remaining = budget - Buffer.byteLength(header);
  const add = (record: Observation) => {
    const text = JSON.stringify(record);
    const cost = Buffer.byteLength(text) + 1;
    if (cost > remaining) return;
    lines.push({ call: record.call, text });
    remaining -= cost;
  };
  for (const issue of issues.reverse()) add(issue);
  for (let index = observations.length - 1; index >= 0 && remaining > 0; index--) {
    const item = observations[index]!;
    if (item.outcome === 'returned') add(item);
  }
  if (!lines.length) return;
  const text = [header, ...lines.sort((a, b) => a.call - b.call).map((line) => line.text)];
  if (remaining > 128) {
    const narration = assistant.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    if (narration) text.push(textExcerpt(narration, remaining - 1));
  }
  return { ...assistant, content: [{ type: 'text', text: text.join('\n') }] };
}
