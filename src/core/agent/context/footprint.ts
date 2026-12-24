import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { resultRef, hasResultHistory } from './result-ref';
import { isMissingToolResult } from '../session/repair';
import { resultIssues } from './result-issues';

type Category =
  | 'instructions'
  | 'user'
  | 'answers'
  | 'calls'
  | 'outputs'
  | 'checkpoints'
  | 'state'
  | 'catalogs'
  | 'other';

export function messageCategory(message: AgentMessage): Category {
  switch (message.role) {
    case 'system':
      return 'instructions';
    case 'user':
      return 'user';
    case 'assistant':
      return message.content.some((block) => block.type === 'toolCall') ? 'calls' : 'answers';
    case 'branchSummary':
    case 'compactionSummary':
      return 'checkpoints';
    case 'bashExecution':
    case 'toolResult':
      return 'outputs';
    case 'custom':
      switch (message.customType) {
        case 'nisyro-project-instructions':
        case 'nisyro-permissions':
          return 'instructions';
        case 'nisyro-ptc':
        case 'nisyro-ptc-scripts':
          return 'catalogs';
        case 'nisyro-checkpoint':
          return 'checkpoints';
        default:
          return 'state';
      }
    default:
      return 'other';
  }
}

interface ToolLoad {
  count: number;
  issues: number;
  tokens: number;
  largest?: { ref: string; tokens: number };
}

function systemSectionTokens(
  system: Extract<AgentMessage, { role: 'system' }>,
  estimate: (message: AgentMessage) => number,
) {
  if (!system.sections) return [];
  return Object.entries(system.sections)
    .filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
    )
    .map(([name, value]) => ({
      name,
      tokens: estimate({
        role: 'system',
        content: '',
        sections: { [name]: value },
        timestamp: system.timestamp,
      }),
    }))
    .sort((left, right) => right.tokens - left.tokens || left.name.localeCompare(right.name));
}

export function contextFootprint(
  messages: readonly AgentMessage[],
  estimate: (message: AgentMessage) => number,
  resolveSystem: typeof import('@earendil-works/pi-ai').getCurrentSystemMessage,
) {
  const system = resolveSystem(messages.filter((message) => message.role === 'system'));
  const categories = new Map<Category, number>();
  const tools = new Map<string, ToolLoad>();
  let sections: ReturnType<typeof systemSectionTokens> = [];
  let tokens = 0;
  let images = 0;
  let issues = 0;
  let turns = 0;
  let rounds = 0;
  if (system) {
    tokens = estimate(system);
    categories.set('instructions', tokens);
    sections = systemSectionTokens(system, estimate);
  }
  for (const message of messages) {
    if (message.role === 'system') continue;
    const cost = estimate(message);
    if (!cost) continue;
    const group = messageCategory(message);
    tokens += cost;
    categories.set(group, (categories.get(group) ?? 0) + cost);
    if (message.role === 'user') turns++;
    if (group === 'calls') rounds++;
    if (message.role === 'user' || message.role === 'toolResult' || message.role === 'custom') {
      if (typeof message.content !== 'string')
        for (const block of message.content) if (block.type === 'image') images++;
    }
    if (message.role !== 'toolResult' || isMissingToolResult(message)) continue;
    const name = message.toolName;
    const item: ToolLoad = tools.get(name) ?? { count: 0, tokens: 0, issues: 0 };
    item.count++;
    item.tokens += cost;
    if (resultIssues(message)) {
      item.issues++;
      issues++;
    }
    if (hasResultHistory(name) && cost > (item.largest?.tokens ?? 0))
      item.largest = { ref: resultRef(message), tokens: cost };
    tools.set(name, item);
  }
  return {
    tokens,
    turns,
    rounds,
    images,
    issues,
    categories: [...categories]
      .map(([name, tokens]) => ({ name, tokens }))
      .sort((a, b) => b.tokens - a.tokens),
    sections,
    tools: [...tools]
      .map(([name, item]) => ({ name, ...item }))
      .sort((a, b) => b.tokens - a.tokens),
  };
}

export type Footprint = ReturnType<typeof contextFootprint>;

function toolAdvice(tool: string) {
  switch (tool) {
    case 'command':
    case 'task_output':
      return 'Inspect diagnostics, matches or tail by ref before requesting more logs.';
    case 'read':
    case 'grep':
    case 'find':
    case 'ls':
      return 'Narrow reads by path and line range. Reuse unchanged evidence.';
    case 'run_code':
      return 'Filter child responses inside run_code. Return only selected rows and totals.';
    case 'tool_search':
      return 'Browse connector summaries first, then load one exact schema.';
    case 'read_skill':
      return 'Use a skill outline and applicable sections.';
    case 'web_fetch':
    case 'web_search':
      return 'Locate passages with recall_output before fetching again.';
    case 'recall_output':
      return 'Use targeted views and small limits.';
    default:
      return 'Inspect a saved result by ref instead of repeating the operation.';
  }
}

export function footprintNotice(report: Footprint) {
  const top = report.categories.slice(0, 3);
  if (!report.tokens || !top.length) return;
  const lines = [
    'Largest estimated shares: ' +
      top
        .map((item) => item.name + ' ' + Math.round((item.tokens * 100) / report.tokens) + '%')
        .join(', ') +
      '.',
  ];
  const section = report.sections[0];
  if (section && section.tokens >= report.tokens * 0.2)
    lines.push(
      'System section ' +
        section.name +
        ' uses about ' +
        Math.round((section.tokens * 100) / report.tokens) +
        '% of the context. Keep it concise or load details on demand.',
    );
  const tool = report.tools[0];
  if (tool && tool.tokens >= report.tokens * 0.12) {
    const name = tool.name.startsWith('mcp_') ? 'connector' : tool.name;
    if (/^[a-z_]{1,40}$/.test(name)) {
      lines.push(name + ' returned ' + tool.count + ' results. ' + toolAdvice(name));
      if (tool.largest && tool.largest.tokens >= 512)
        lines.push(
          'Largest saved ' + name + ' result: recall_output ref=' + tool.largest.ref + '.',
        );
    }
  } else if (report.images > 2) lines.push('Avoid repeating unchanged images.');
  else if (top[0]?.name === 'calls')
    lines.push('Keep tool arguments concise. Reuse saved scripts when available.');
  if (report.issues > 0)
    lines.push('Check recorded issues with recall_output issuesOnly=true before retrying.');
  return lines.join(' ');
}
