import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { markdownOutline } from '../markdown-navigation';
import { diagnosticSummary } from '../inspection/diagnostics';
import { encodedSize } from '../text-navigation';
import { resultIssues } from '../result-issues';
import { collapsedLog, logHighlights } from './log';
import { structuredPreview } from './structured';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;

function outlineSummary(text: string, budget: number) {
  if (budget < 512 || !/^ {0,3}#{1,6}\s/m.test(text)) return;
  const { headings, totalHeadings } = markdownOutline(text, 0, 12, budget);
  if (headings.length < 2) return;
  const lines = ['Headings (line, title), ' + totalHeadings + ' total:'];
  let remaining = budget - encodedSize(lines);
  for (const { line, title } of headings) {
    const label = JSON.stringify([line, title]);
    const cost = Buffer.byteLength(label) + 1;
    if (cost > remaining) break;
    remaining -= cost;
    lines.push(label);
  }
  return lines.length > 1 ? lines.join('\n') : undefined;
}

export function evidencePreview(message: Result, text: string, budget: number) {
  const tool = message.toolName;
  if (budget < 256) return;
  if (tool === 'read_skill' || tool === 'web_fetch' || tool === 'read') {
    const outline = outlineSummary(text, Math.floor(budget / 2));
    if (outline) return { insert: outline };
  }
  if (tool !== 'read' && tool !== 'read_skill') {
    const json = structuredPreview(text, budget);
    if (json) return { body: json };
  }
  if (tool !== 'command' && tool !== 'run_code' && tool !== 'task_output') return;
  const compact = collapsedLog(text, budget);
  if (compact !== undefined && compact.trim()) return { body: compact };
  const allowance = Math.floor(budget * 0.55);
  if (resultIssues(message)) {
    const issues = diagnosticSummary(text, allowance);
    if (issues) return { insert: '[Possible diagnostics]\n' + issues };
  }
  const selected = logHighlights(text, allowance);
  if (selected) return { insert: '[Selected log lines]\n' + selected };
}
