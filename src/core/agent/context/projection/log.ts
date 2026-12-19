import { stripVTControlCharacters } from 'node:util';
import { sourceLines, shortLabel, encodedSize } from '../text-navigation';

interface Run {
  line: number;
  count: number;
  value: string;
  last: string;
  key: string;
}

function progressKey(line: string) {
  if (line.includes('%') && /\d+(?:\.\d+)?%/.test(line))
    return line.replace(/\d+(?:\.\d+)?%/g, '%').replace(/[=#>█░▓-]{3,}/gu, '...');
  return line;
}

function* runs(text: string): Generator<Run> {
  let current: Run | undefined;
  for (const row of sourceLines(text)) {
    const body = stripVTControlCharacters(row.body);
    const value = body.includes('\r') ? (body.split('\r').filter(Boolean).at(-1) ?? '') : body;
    const key = progressKey(value);
    if (current && current.key === key) {
      current.count++;
      current.last = value;
      continue;
    }
    if (current) yield current;
    current = { line: row.number, count: 1, value, last: value, key };
  }
  if (current) yield current;
}

export function collapsedLog(text: string, budget: number) {
  if (!text.includes('\n') && !text.includes('\r')) return;
  const lines = [];
  let remaining = budget - 96;
  let elided = 0;
  for (const group of runs(text)) {
    const cost = Buffer.byteLength(group.value) + 1;
    if (cost > remaining) return;
    remaining -= cost;
    lines.push(group.value);
    if (group.count < 2) continue;
    const identical = group.key === group.value && group.value === group.last;
    const last = identical ? '' : group.last;
    const label = identical
      ? '[Repeated through line ' + (group.line + group.count - 1) + ']'
      : '[Progress through line ' + (group.line + group.count - 1) + '] ' + last;
    remaining -= Buffer.byteLength(label) + 1;
    if (remaining < 0) return;
    lines.push(label);
    elided += group.count - 1;
  }
  const output = lines.join('\n');
  if (!elided && Buffer.byteLength(output) > budget - 128) return;
  return output;
}

interface SummaryLine {
  line: number;
  text: string;
  key: string;
  importance: number;
}

function classify(line: string) {
  if (
    /^(?:Test Files|Tests|Suites|Tests run|Failures|Errors|Duration|Time|Snapshots|Coverage)\s*[:\d]/i.test(
      line,
    )
  )
    return { key: line.split(/[:\d]/, 1)[0]!.trim().toLowerCase(), importance: 5 };
  if (/^(?:ok\s+|PASS\s+|FAIL\s+|FAILED\s+|not ok\s+)/.test(line))
    return { key: line.split(/\s+/)[0]!, importance: 3 };
  if (/\b\d+\s+(?:failed|passed|skipped|warnings?|errors?)\b/i.test(line))
    return { key: 'totals', importance: 5 };
  if (
    /^(?:exit code|finished|completed|build succeeded|build failed|done in|successfully)\b/i.test(
      line,
    )
  )
    return { key: 'completion', importance: 4 };
  if (/^(?:full_output_path|nextOffset|output_truncated|exitCode|taskId)\b/i.test(line))
    return { key: line.split(/[:\s]/, 1)[0]!, importance: 6 };
  if (/^(?:packages|files|chunks|modules|assets)\s*[:\d]/i.test(line))
    return { key: 'volume', importance: 2 };
}

export function logHighlights(text: string, budget: number) {
  const candidates = new Map<string, SummaryLine>();
  for (const row of sourceLines(text)) {
    const body = stripVTControlCharacters(row.body.slice(0, 1024)).trim();
    const match = classify(body);
    if (!match) continue;
    const candidate = { ...match, line: row.number, text: shortLabel(body, 256) };
    candidates.set(candidate.key, candidate);
  }
  const selected: SummaryLine[] = [];
  let remaining = budget - 48;
  for (const row of [...candidates.values()].sort(
    (a, b) => b.importance - a.importance || b.line - a.line,
  )) {
    const cost = encodedSize({ line: row.line, text: row.text }) + 1;
    if (cost > remaining) continue;
    selected.push(row);
    remaining -= cost;
  }
  if (!selected.length) return;
  return selected
    .sort((a, b) => a.line - b.line)
    .map(({ line, text }) => JSON.stringify({ line, text }))
    .join('\n');
}
