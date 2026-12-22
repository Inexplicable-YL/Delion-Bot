import { shellPatternRisk } from './dangerous-patterns';
import { findHeredocBodies, splitCommand, type HeredocBodyRange } from './bash-split';
import { shellTokenize } from './shell-tokenize';

const HEREDOC_PATTERN = /<<-?\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/;

const STDIN_SHELL_INTERPRETERS: ReadonlySet<string> = new Set([
  'bash',
  'sh',
  'zsh',
  'fish',
  'ksh',
  'dash',
]);
const STDIN_CODE_INTERPRETERS: ReadonlySet<string> = new Set([
  ...STDIN_SHELL_INTERPRETERS,
  'node',
  'deno',
  'python',
  'python3',
  'ruby',
]);
const SHELL_WRAPPERS = new Set(['sudo', 'env', 'command', 'exec']);
const TEXT_DATA_LONG_OPTIONS = new Set([
  '--body',
  '--caption',
  '--comment',
  '--content',
  '--description',
  '--markdown',
  '--message',
  '--note',
  '--prompt',
  '--reason',
  '--text',
  '--title',
]);

type ShellTokenSpan = {
  raw: string;
  value: string;
  start: number;
  end: number;
};

export function getShellPermissionCheckSurface(command: string): string {
  return stripNonExecutedEchoPrintfData(
    stripNonExecutedOptionValues(stripNonExecutedHeredocBodies(command)),
  );
}

export function commandHasExecutedHeredocBody(command: string): boolean {
  return commandFeedsHeredocTo(command, STDIN_CODE_INTERPRETERS);
}

export function commandHasShellScriptHeredocBody(command: string): boolean {
  return commandFeedsHeredocTo(command, STDIN_SHELL_INTERPRETERS);
}

function commandFeedsHeredocTo(command: string, interpreters: ReadonlySet<string>): boolean {
  if (!HEREDOC_PATTERN.test(command)) return false;

  return command
    .replace(/\r\n/g, '\n')
    .split('\n')
    .some((line) => HEREDOC_PATTERN.test(line) && heredocBodyIsExecuted(line, interpreters));
}

const HEREDOC_DATA_ONLY_COMMANDS = new Set([
  'cat',
  'tee',
  'echo',
  'cd',
  'mkdir',
  'ls',
  'pwd',
  'true',
  'false',
  ':',
]);

const GIT_MESSAGE_SUBCOMMANDS = new Set(['commit', 'tag', 'notes']);

const GIT_STDIN_PROGRAM_OPTION = /^(?:--edit|--patch|--interactive|-[A-Za-z]*[epi][A-Za-z]*)$/;

function readsMessageFromStdin(args: readonly string[]): boolean {
  return args.some(
    (arg, i) =>
      arg === '-F-' || arg === '--file=-' || (/^(?:-F|--file)$/.test(arg) && args[i + 1] === '-'),
  );
}

function isDataOnlyHeredocConsumer(segment: string): boolean {
  const tokens = shellTokenize(removeRanges(segment, findHeredocBodies(segment)));

  const word = tokens[0]?.toLowerCase();
  if (word === undefined || word.includes('/')) return false;
  if (HEREDOC_DATA_ONLY_COMMANDS.has(word)) return true;
  if (word !== 'git') return false;

  let i = 1;
  while (tokens[i] === '-C') i += 2;
  const subcommand = tokens[i] ?? '';
  const args = tokens.slice(i + 1);
  if (args.some((arg) => GIT_STDIN_PROGRAM_OPTION.test(arg))) return false;
  if (subcommand === 'add') return true;

  return GIT_MESSAGE_SUBCOMMANDS.has(subcommand) && readsMessageFromStdin(args);
}

function removeRanges(text: string, ranges: readonly HeredocBodyRange[]): string {
  let result = '';
  let cursor = 0;
  for (const range of ranges) {
    result += `${text.slice(cursor, range.start)}\n`;
    cursor = range.end;
  }
  return result + text.slice(cursor);
}

const HEREDOC_UNSAFE_SURFACE = /[(){}`]|(?:^|[;&|\n])\s*[A-Za-z_][A-Za-z0-9_]*=/;

export function stripDataHeredocBodies(command: string): string {
  const bodies = findHeredocBodies(command);
  if (bodies.length === 0) return command;
  const bodyRunsSubstitution = bodies.some(
    (body) =>
      !body.quoted && /\$\(|`/.test(command.slice(body.start, body.end).replace(/\\\r?\n/g, '')),
  );
  if (bodyRunsSubstitution) return command;
  const surface = removeRanges(command, bodies);

  const structure = surface.replace(/\\\r?\n/g, '');
  if (HEREDOC_UNSAFE_SURFACE.test(structure)) return command;
  const segments = splitCommand(command);
  if (!segments.every(isDataOnlyHeredocConsumer)) return command;

  const writesFiles = />/.test(structure) || segments.some((s) => shellTokenize(s)[0] === 'tee');
  if (writesFiles && segments.some((s) => shellTokenize(s)[0] === 'git')) return command;
  return surface;
}

function stripNonExecutedHeredocBodies(command: string): string {
  if (!HEREDOC_PATTERN.test(command)) return command;

  const lines = command.replace(/\r\n/g, '\n').split('\n');
  const keptLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const marker = line.match(HEREDOC_PATTERN);
    if (!marker) {
      keptLines.push(line);
      continue;
    }

    const delimiter = marker[1] ?? marker[2] ?? marker[3];
    if (!delimiter) {
      keptLines.push(line);
      continue;
    }

    const allowIndentedTerminator = marker[0].startsWith('<<-');
    const bodyLines: string[] = [];
    keptLines.push(line);

    let terminator: string | undefined;
    while (i + 1 < lines.length) {
      i++;
      const bodyLine = lines[i]!;
      const comparable = allowIndentedTerminator ? bodyLine.replace(/^\t+/, '') : bodyLine;
      if (comparable === delimiter) {
        terminator = bodyLine;
        break;
      }
      bodyLines.push(bodyLine);
    }

    if (heredocBodyIsExecuted(line)) keptLines.push(...bodyLines);
    if (terminator !== undefined) keptLines.push(terminator);
  }

  return keptLines.join('\n');
}

function stripNonExecutedEchoPrintfData(command: string): string {
  const tokens = shellTokenize(command.trim());
  const firstWord = tokens[0];
  if (
    (firstWord === 'echo' || firstWord === 'printf') &&
    !/[`]|\$\(|\\x/.test(command) &&
    !/[<>]/.test(command) &&
    !/[;&]/.test(command) &&
    !hasUnquotedPipe(command)
  ) {
    return firstWord;
  }
  return command;
}

function stripNonExecutedOptionValues(command: string): string {
  const tokens = shellTokenizeWithSpans(command);
  const replacements: Array<{ start: number; end: number; value: string }> = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const optionWithEquals = getLongOptionEqualsValue(token.raw);
    if (optionWithEquals && shouldMaskLongOptionValue(optionWithEquals.option, optionWithEquals)) {
      replacements.push({
        start: token.start + optionWithEquals.valueStart,
        end: token.start + optionWithEquals.valueEnd,
        value: optionWithEquals.replacement,
      });
      continue;
    }

    if (!isMaskableLongOption(token.value)) continue;
    const next = tokens[i + 1];
    if (!next) continue;
    const quoted = getFullyQuotedTokenValue(next.raw);
    if (!quoted || !shouldMaskLongOptionValue(token.value, quoted)) continue;

    replacements.push({
      start: next.start + quoted.valueStart,
      end: next.start + quoted.valueEnd,
      value: quoted.replacement,
    });
    i++;
  }

  if (replacements.length === 0) return command;

  let out = '';
  let cursor = 0;
  for (const replacement of replacements) {
    out += command.slice(cursor, replacement.start);
    out += replacement.value;
    cursor = replacement.end;
  }
  out += command.slice(cursor);
  return out;
}

function shellTokenizeWithSpans(input: string): ShellTokenSpan[] {
  const tokens: ShellTokenSpan[] = [];
  let raw = '';
  let value = '';
  let start = -1;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  const pushToken = (end: number) => {
    if (start === -1) return;
    tokens.push({ raw, value, start, end });
    raw = '';
    value = '';
    start = -1;
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (start === -1 && !/\s/.test(ch)) start = i;

    if (escaped) {
      raw += ch;
      value += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\' && !inSingleQuote) {
      raw += ch;
      escaped = true;
      continue;
    }

    if (ch === "'" && !inDoubleQuote) {
      raw += ch;
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      raw += ch;
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (/\s/.test(ch) && !inSingleQuote && !inDoubleQuote) {
      pushToken(i);
      continue;
    }

    raw += ch;
    value += ch;
  }

  pushToken(input.length);
  return tokens;
}

function getLongOptionEqualsValue(raw: string): {
  option: string;
  rawValue: string;
  quote: string;
  valueStart: number;
  valueEnd: number;
  replacement: string;
} | null {
  const match = raw.match(/^(--[A-Za-z0-9][A-Za-z0-9._-]*)=(['"])/);
  if (!match) return null;
  const option = match[1]!;
  const quote = match[2]!;
  const minLength = match[0].length + 1;
  if (!isMaskableLongOption(option) || raw.length < minLength || raw[raw.length - 1] !== quote) {
    return null;
  }
  const valueStart = match[0].length;
  const valueEnd = raw.length - 1;
  const rawValue = raw.slice(valueStart, valueEnd);
  return { option, rawValue, quote, valueStart, valueEnd, replacement: '<option-value>' };
}

function getFullyQuotedTokenValue(raw: string): {
  rawValue: string;
  quote: string;
  valueStart: number;
  valueEnd: number;
  replacement: string;
} | null {
  if (raw.length < 2) return null;
  const quote = raw[0];
  if ((quote !== '"' && quote !== "'") || raw[raw.length - 1] !== quote) return null;
  return {
    rawValue: raw.slice(1, -1),
    quote,
    valueStart: 1,
    valueEnd: raw.length - 1,
    replacement: '<option-value>',
  };
}

function isMaskableLongOption(option: string): boolean {
  return TEXT_DATA_LONG_OPTIONS.has(option);
}

function shouldMaskLongOptionValue(
  option: string,
  value: { rawValue: string; quote: string },
): boolean {
  if (!isMaskableLongOption(option)) return false;
  return !containsExecutableExpansion(value.rawValue, value.quote);
}

function containsExecutableExpansion(rawValue: string, quote: string): boolean {
  if (quote === "'") return false;

  let escaped = false;
  for (let i = 0; i < rawValue.length; i++) {
    const ch = rawValue[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '`') return true;
    if (ch === '$' && rawValue[i + 1] === '(') return true;
    if ((ch === '<' || ch === '>') && rawValue[i + 1] === '(') return true;
  }
  return false;
}

function heredocBodyIsExecuted(
  commandLine: string,
  interpreters: ReadonlySet<string> = STDIN_CODE_INTERPRETERS,
): boolean {
  return (
    hasUnquotedPipeToInterpreter(commandLine, interpreters) ||
    startsWithInterpreter(commandLine, interpreters)
  );
}

function hasUnquotedPipeToInterpreter(input: string, interpreters: ReadonlySet<string>): boolean {
  const pipeIndex = findUnquotedPipe(input);
  if (pipeIndex === -1) return false;

  const tokens = shellTokenize(input.slice(pipeIndex + 1).trim());
  return isInterpreterToken(tokens[skipShellWrappers(tokens)], interpreters);
}

function hasUnquotedPipe(input: string): boolean {
  return findUnquotedPipe(input) !== -1;
}

function hasUnquotedRmAtCommandStart(input: string): boolean {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;
  let atBoundary = true;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (escaped) {
      escaped = false;
      atBoundary = false;
      continue;
    }
    if (ch === '\\' && !inSingleQuote) {
      escaped = true;
      atBoundary = false;
      continue;
    }
    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      atBoundary = false;
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      atBoundary = false;
      continue;
    }

    if (inSingleQuote || inDoubleQuote) {
      atBoundary = false;
      continue;
    }

    if (ch === ';' || ch === '&' || ch === '\n') {
      atBoundary = true;
      continue;
    }
    if (ch === '|') {
      atBoundary = true;
      continue;
    }

    if (/\s/.test(ch)) {
      continue;
    }

    if (atBoundary && ch === 'r' && input[i + 1] === 'm' && /\s/.test(input[i + 2] ?? '')) {
      return true;
    }

    atBoundary = false;
  }
  return false;
}

function findUnquotedPipe(input: string): number {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingleQuote) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (ch === '|' && !inSingleQuote && !inDoubleQuote && input[i + 1] !== '|') return i;
  }

  return -1;
}

function startsWithInterpreter(commandLine: string, interpreters: ReadonlySet<string>): boolean {
  const withoutHeredoc = commandLine.replace(HEREDOC_PATTERN, '');
  const tokens = shellTokenize(withoutHeredoc);
  return isInterpreterToken(tokens[skipShellWrappers(tokens)], interpreters);
}

function skipShellWrappers(tokens: string[]): number {
  let i = 0;
  while (SHELL_WRAPPERS.has(tokens[i] ?? '')) {
    const wrapper = tokens[i];
    i++;
    if (wrapper === 'env') {
      while (tokens[i]?.startsWith('-') || tokens[i]?.includes('=')) i++;
    }
    if (wrapper === 'command' && tokens[i] === '--') i++;
  }
  return i;
}

function isInterpreterToken(token: string | undefined, interpreters: ReadonlySet<string>): boolean {
  const executable = token?.split('/').pop();
  return executable ? interpreters.has(executable) : false;
}

export function dynamicShellSyntax(surface: string) {
  return /[$<>]\(|`[^`]*`|\beval\b|^\s*(?:source|\.)\s+/.test(surface);
}

export function checkDangerousPatterns(surface: string) {
  if (hasUnquotedRmAtCommandStart(surface)) return 'effect';
  if (!commandStartsWithReadOnlyDataTool(surface)) return shellPatternRisk(surface);
}

const READ_ONLY_DATA_TOOLS: ReadonlySet<string> = new Set(['grep', 'rg', 'sed', 'awk', 'jq', 'yq']);

function commandStartsWithReadOnlyDataTool(command: string): boolean {
  const tokens = shellTokenize(command.trim());
  let i = 0;

  while (i < tokens.length && /^[A-Z_][A-Z0-9_]*=/i.test(tokens[i] ?? '')) i++;
  const first = tokens[i];
  if (!first) return false;

  const exe = first.split('/').pop();
  return READ_ONLY_DATA_TOOLS.has(exe ?? '');
}
