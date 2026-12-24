import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { runtimeContextDetails } from '../runtime-context';

type Estimate = (message: AgentMessage) => number;
type System = Extract<AgentMessage, { role: 'system' }>;

interface SectionRow {
  source: 'system' | 'runtime';
  kind: 'content' | 'section' | 'tools' | 'runtime_section';
  name: string;
  tokens: number;
  bytes: number;
  chars: number;
  lines: number;
}

function textStats(value: string) {
  return {
    bytes: Buffer.byteLength(value),
    chars: value.length,
    lines: value ? value.split('\n').length : 0,
  };
}

function contentText(content: System['content']) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter(Boolean)
    .join('\n');
}

function systemSections(system: System | undefined, estimate: Estimate) {
  if (!system) return [];
  const rows: SectionRow[] = [];
  const base = contentText(system.content);
  if (base) {
    const tokens = estimate({
      role: 'system',
      content: system.content,
      timestamp: system.timestamp,
    });
    if (tokens > 0)
      rows.push({
        source: 'system',
        kind: 'content',
        name: 'content',
        tokens,
        ...textStats(base),
      });
  }
  for (const [name, value] of Object.entries(system.sections ?? {})) {
    if (typeof value !== 'string' || !value) continue;
    const tokens = estimate({
      role: 'system',
      content: '',
      sections: { [name]: value },
      timestamp: system.timestamp,
    });
    if (tokens > 0)
      rows.push({
        source: 'system',
        kind: 'section',
        name,
        tokens,
        ...textStats(value),
      });
  }
  if (system.toolsAdded?.length) {
    const value = JSON.stringify(system.toolsAdded);
    const tokens = estimate({
      role: 'system',
      content: '',
      toolsAdded: system.toolsAdded,
      timestamp: system.timestamp,
    });
    if (tokens > 0)
      rows.push({
        source: 'system',
        kind: 'tools',
        name: 'tool_declarations',
        tokens,
        ...textStats(value),
      });
  }
  return rows;
}

function runtimeSections(messages: readonly AgentMessage[], estimate: Estimate) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    const details = runtimeContextDetails(message);
    if (!details) continue;
    const rows: SectionRow[] = [];
    for (const [name, value] of Object.entries(details.sections)) {
      if (typeof value !== 'string' || !value) continue;
      const content = `Updated system prompt section "${name}":\n\n${value}`;
      const tokens = estimate({
        role: 'custom',
        customType: 'nisyro-context',
        content,
        display: false,
        timestamp: message.timestamp,
      });
      if (tokens > 0)
        rows.push({
          source: 'runtime',
          kind: 'runtime_section',
          name,
          tokens,
          ...textStats(value),
        });
    }
    return rows;
  }
  return [];
}

export function sectionReport(
  messages: readonly AgentMessage[],
  estimate: Estimate,
  resolveSystem: typeof import('@earendil-works/pi-ai').getCurrentSystemMessage,
) {
  const system = resolveSystem(messages.filter((message) => message.role === 'system'));
  const rows = [...systemSections(system, estimate), ...runtimeSections(messages, estimate)].sort(
    (left, right) => right.tokens - left.tokens || left.name.localeCompare(right.name),
  );
  const systemTokens = rows
    .filter(({ source }) => source === 'system')
    .reduce((sum, { tokens }) => sum + tokens, 0);
  const runtimeTokens = rows
    .filter(({ source }) => source === 'runtime')
    .reduce((sum, { tokens }) => sum + tokens, 0);
  const largest = rows[0];
  return {
    rows,
    summary: {
      sectionCount: rows.length,
      sectionTokens: systemTokens + runtimeTokens,
      systemTokens,
      runtimeTokens,
      ...(largest && {
        largest: { name: largest.name, source: largest.source, tokens: largest.tokens },
      }),
    },
  };
}
