import { POWERSHELL_READ_ONLY_COMMANDS, tokenizeSimplePowerShell } from './safe-command';
const PIPELINE_TAIL_COMMANDS: ReadonlySet<string> = new Set([
  'select-string',
  'select-object',
  'measure-object',
  'sort-object',
  'format-list',
  'format-table',
  'out-string',
  'select',
  'measure',
  'sort',
]);

const CONTENT_READERS: ReadonlySet<string> = new Set([
  'get-content',
  'select-string',
  'gc',
  'cat',
  'type',
  'sls',
]);

const NON_PATH_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-pattern',
  '-encoding',
  '-tail',
  '-totalcount',
  '-head',
  '-first',
  '-last',
  '-depth',
  '-context',
]);

const PROVIDER_QUALIFIED = /^[A-Za-z][A-Za-z0-9_]+:/;
const WILDCARD = /[*?[\]]/;
const DOTNET_READ_ALL_TEXT =
  /^[ \t]*\[(?:System\.)?IO\.File\]::ReadAllText\([ \t]*(?:'([^']+)'|"([^"$`]+)")[ \t]*\)[ \t]*$/i;

export function powerShellReadOnlyOperands(command: string): string[] | undefined {
  if (/[`$@#;{}\r\n\u2018-\u201f]/.test(command)) return;
  const segments = splitPowerShellPipeline(command);
  if (!segments) return undefined;
  const operands: string[] = [];
  for (const [index, segment] of segments.entries()) {
    const found = segmentOperands(segment, index === 0);
    if (!found) return undefined;
    operands.push(...found);
  }
  return operands;
}

function splitPowerShellPipeline(command: string): string[] | undefined {
  const segments: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const character = command.charAt(index);
    if (quote) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') quote = character;
    else if (character === '|') {
      segments.push(command.slice(start, index));
      start = index + 1;
    }
  }
  if (quote) return undefined;
  segments.push(command.slice(start));
  return segments.every((segment) => segment.trim().length > 0) ? segments : undefined;
}

function segmentOperands(segment: string, isSource: boolean): string[] | undefined {
  if (isSource) {
    const dotNetPath = dotNetReadAllTextPath(segment);
    if (dotNetPath !== undefined) return [dotNetPath];
  }
  const tokens = tokenizeSimplePowerShell(segment);
  const first = tokens?.[0];
  if (!tokens || first === undefined) return undefined;
  const name = first.toLowerCase();
  const allowed = isSource
    ? POWERSHELL_READ_ONLY_COMMANDS.has(name)
    : PIPELINE_TAIL_COMMANDS.has(name);
  return allowed ? commandOperands(name, tokens.slice(1)) : undefined;
}

function dotNetReadAllTextPath(segment: string): string | undefined {
  const match = DOTNET_READ_ALL_TEXT.exec(segment);
  const literal = match?.[1] ?? match?.[2];
  return literal === undefined ? undefined : pathOperand('get-content', literal);
}

function commandOperands(name: string, args: readonly string[]): string[] | undefined {
  const operands: string[] = [];
  let skipValue = false;
  for (const arg of args) {
    if (skipValue) {
      skipValue = false;
      continue;
    }
    const lower = arg.toLowerCase();
    if (/^-(?:online|(?:out|error|warning|information|pipeline)variable)/.test(lower))
      return undefined;
    const isOption = lower.startsWith('-');
    if (isOption && !lower.includes(':')) {
      skipValue = NON_PATH_VALUE_OPTIONS.has(lower);
      continue;
    }
    const operand = pathOperand(name, isOption ? arg.slice(arg.indexOf(':') + 1) : arg);
    if (operand === undefined) return undefined;
    operands.push(operand);
  }
  return operands;
}

function pathOperand(name: string, value: string): string | undefined {
  if (!value || value.startsWith('@')) return undefined;
  if (PROVIDER_QUALIFIED.test(value)) return undefined;
  if (value.startsWith('\\\\') || value.startsWith('//')) return undefined;
  if (!WILDCARD.test(value)) return value;
  return CONTENT_READERS.has(name) ? undefined : wildcardParent(value);
}

function wildcardParent(value: string): string {
  const prefix = value.slice(0, value.search(WILDCARD));
  const cut = Math.max(prefix.lastIndexOf('/'), prefix.lastIndexOf('\\'));
  return cut < 0 ? '.' : prefix.slice(0, cut + 1);
}
