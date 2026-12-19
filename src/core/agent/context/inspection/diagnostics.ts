import { stripVTControlCharacters } from 'node:util';
import { shortLabel, sourceLines } from '../text-navigation';
import { includesQuery, collectPage, type PageOptions } from './page';

type Severity = 'error' | 'warning' | 'failure' | 'trace';
interface Location {
  path: string;
  line: number;
  column?: number;
}
interface Diagnostic {
  severity: Severity;
  text: string;
  line: number;
  offset: number;
  location?: Location;
  code?: string;
}

function location(path: string, line: string, column?: string): Location {
  return {
    path: shortLabel(path.trim(), 240),
    line: Number(line),
    ...(column && { column: Number(column) }),
  };
}

function diagnosticLocation(body: string) {
  const python = /File "([^"]+)", line (\d+)/.exec(body);
  if (python) return location(python[1]!, python[2]!);
  const parens = /^(.+?)\((\d+),(\d+)\)\s*:/.exec(body);
  if (parens) return location(parens[1]!, parens[2]!, parens[3]);
  const colon = /^(?:\s*-->\s*|\s*at (?:.*? \()?)?(.+?):(\d+)(?::(\d+))?(?:[:)\s]|$)/.exec(body);
  if (colon) return location(colon[1]!, colon[2]!, colon[3]);
}

function classify(body: string): Severity | undefined {
  if (/^(?:(?:FAIL|FAILED|FAILURE)\b|not ok\b|[×✗✘❯]\s|Test failed\b|--- FAIL:)/i.test(body))
    return 'failure';
  if (/^(?:\d+\s+(?:tests?\s+)?failed\b|Tests?:.*[1-9]\d* failed\b)/i.test(body)) return 'failure';
  if (
    /^(?:Traceback \(most recent call last\)|Caused by:|at .+\(\S+:\d+:\d+\)|File ".+", line \d+|--> )/.test(
      body,
    )
  )
    return 'trace';
  if (
    /^(?:panic:|fatal:|error\b|npm (?:ERR!|error)\b|uncaught\b|UnhandledPromiseRejection|segmentation fault|exception\b)/i.test(
      body,
    )
  )
    return 'error';
  if (
    /\b(?:[a-zA-Z]+(?:Error|Exception)|ERR_[A-Z_0-9]+|EACCES|ENOENT|ENOSPC|ECONNREFUSED|ETIMEDOUT)\b/.test(
      body,
    )
  )
    return 'error';
  if (
    /\b(?:cannot find module|command not found|permission denied|no such file or directory|timed out|out of memory|build failed|exit code [1-9]\d*)\b/i.test(
      body,
    )
  )
    return 'error';
  if (
    /(?:[:\]]\s*|\[|\s)(?:fatal error|error|fatal)(?:\b|:)/i.test(body) &&
    !/\b0 errors?\b/i.test(body)
  )
    return 'error';
  if (/(?:^|:\s*|\[)(?:warn(?:ing)?|deprecated)\b/i.test(body)) return 'warning';
}

export function* diagnostics(text: string, query?: string): Generator<Diagnostic> {
  for (const row of sourceLines(text)) {
    if (!row.body.trim()) continue;
    const body = stripVTControlCharacters(row.body.slice(0, 4096)).trim();
    const severity = classify(body);
    if (!severity || !includesQuery(query, body)) continue;
    const code = /\b(?:TS\d{3,6}|E\d{3,5}|CS\d{3,5}|ERR_[A-Z0-9_]+)\b/.exec(body)?.[0];
    const at = diagnosticLocation(body);
    yield {
      severity,
      line: row.number,
      offset: row.start,
      text: shortLabel(body, 512),
      ...(at && { location: at }),
      ...(code && { code }),
    };
  }
}

export function diagnosticsPage(text: string, options: PageOptions) {
  function* rows() {
    for (const value of diagnostics(text, options.query)) yield { position: value.offset, value };
  }
  return {
    ...collectPage(rows(), options),
    heuristic: true,
  };
}

export function diagnosticSummary(text: string, budget: number) {
  const counts = { error: 0, warning: 0, failure: 0, trace: 0 };
  const samples = new Map<Severity, Diagnostic[]>();
  const seen = new Set<string>();
  for (const item of diagnostics(text)) {
    counts[item.severity]++;
    const group = samples.get(item.severity) ?? [];
    if (group.length >= 4 || seen.has(item.text)) continue;
    group.push(item);
    samples.set(item.severity, group);
    seen.add(item.text);
  }
  if (!samples.size) return;
  const lines = [];
  const header = Object.entries(counts)
    .filter(([, count]) => count)
    .map(([key, n]) => key + '=' + n)
    .join(' ');
  let remaining = budget - Buffer.byteLength(header) - 16;
  for (const severity of ['failure', 'error', 'warning', 'trace'] as const) {
    for (const row of samples.get(severity) ?? []) {
      if (remaining < 64) break;
      const prefix = 'L' + row.line + ' ';
      const body = shortLabel(row.text, Math.min(320, remaining - prefix.length - 1));
      const line = prefix + body;
      lines.push(line);
      remaining -= Buffer.byteLength(line) + 1;
    }
  }
  if (lines.length) return [header, ...lines].join('\n');
}
