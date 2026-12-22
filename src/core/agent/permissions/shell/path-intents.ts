import { shellTokenize, shellTokenizeWithMetadata, type ShellToken } from './shell-tokenize';
import { splitCommand, findHeredocBodyRanges } from './bash-split';
import { consumeBashExecutionPrefix } from './bash-wrapper-unwrap';
export type PathCapabilityAction = 'read' | 'write' | 'delete' | 'execute';

export type PathCapabilityIntent = {
  path: string;
  action: PathCapabilityAction;

  pathSyntax?: ShellToken['pathSyntax'];
};

export function readBashCommand(
  command: string,
  includePathSyntax = false,
): { executable: string; args: string[]; argTokens?: ShellToken[] } | undefined {
  const words = shellTokenizeWithMetadata(command, includePathSyntax);
  const tokens = words.map((word) => word.value);
  const start = consumeBashExecutionPrefix(tokens);
  const executable = tokens[start];
  return executable
    ? {
        executable,
        args: tokens.slice(start + 1),
        ...(includePathSyntax ? { argTokens: words.slice(start + 1) } : {}),
      }
    : undefined;
}

export function gitBashCommandName(executable: string): string {
  return (
    executable
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/\.exe$/i, '')
      .toLowerCase() ?? ''
  );
}
function sourcePathHasDynamicShape(token: string): boolean {
  if (token.includes('$')) return true;
  if (token.includes('`')) return true;
  if (/[*?[\]]/.test(token)) return true;
  if (token.includes('<(') || token.includes('>(')) return true;
  return false;
}

export function extractSourceTarget(command: string): string | undefined {
  const trimmed = command.trim();
  if (trimmed.length === 0) return undefined;

  if (trimmed.startsWith('.') && trimmed.length > 1) {
    const afterDot = trimmed[1]!;
    if (!/\s/.test(afterDot)) return undefined;
  }

  const tokens = shellTokenize(trimmed);
  if (tokens.length < 2) return undefined;
  const head = tokens[0];
  if (head !== 'source' && head !== '.') return undefined;
  const target = tokens[1]!;
  if (sourcePathHasDynamicShape(target)) return undefined;
  return target;
}

export const DISCARD_SINK_TARGETS: ReadonlySet<string> = new Set([
  '/dev/null',
  '/dev/stderr',
  '/dev/stdout',
  '/dev/tty',
]);

export function isDiscardSinkTarget(target: string): boolean {
  return DISCARD_SINK_TARGETS.has(target);
}

function isLikelyLocalPath(value: string): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('.') ||
    value.startsWith('~/') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.includes('/') ||
    value.includes('\\')
  );
}

export const READ_PATH_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'wc']);
export const SEARCH_PATH_COMMANDS = new Set(['grep', 'rg']);
const EXECUTE_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);

const DIRECTORY_CHANGE_COMMANDS = new Set(['cd', 'pushd', 'popd']);

export function commandChangesDirectory(command: string): boolean {
  for (const rawSubcommand of splitCommand(command)) {
    const tokens = shellTokenize(maskHeredocBodies(rawSubcommand).trim());
    const head = normalizeCommandToken(tokens[skipEnvPrefixes(tokens)]);
    if (head && DIRECTORY_CHANGE_COMMANDS.has(head)) return true;
  }
  return false;
}

export function extractBashPathIntents(
  command: string,
  windowsPosix = false,
  options: { retainDynamicTargets?: boolean } = {},
): PathCapabilityIntent[] {
  const retainDynamic = options.retainDynamicTargets === true;
  const intents: PathCapabilityIntent[] = [];
  for (const rawSubcommand of splitCommand(command)) {
    const subcommand = maskHeredocBodies(rawSubcommand);
    intents.push(...extractRedirectIntents(subcommand, retainDynamic));

    const sourceTarget = extractSourceTarget(subcommand);
    if (sourceTarget) {
      if (sourceTarget !== '/dev/stdin') {
        intents.push({ path: sourceTarget, action: 'execute' });
      }
      continue;
    }

    const tokens = shellTokenize(subcommand.trim());
    if (tokens.length === 0) continue;
    const commandIndex = skipEnvPrefixes(tokens);
    const parsed = windowsPosix ? readBashCommand(subcommand, retainDynamic) : undefined;
    const head = parsed
      ? gitBashCommandName(parsed.executable)
      : normalizeCommandToken(tokens[commandIndex]);
    if (!head) continue;
    const args = parsed?.args ?? tokens.slice(commandIndex + 1);
    const operands: Array<string | ShellToken> = parsed?.argTokens ?? args;
    const pushOperand = (operand: string | ShellToken, action: PathCapabilityAction) => {
      intents.push(
        typeof operand === 'string'
          ? { path: operand, action }
          : { path: operand.value, action, pathSyntax: operand.pathSyntax },
      );
    };

    if (windowsPosix && ['robocopy', 'xcopy'].includes(head)) {
      const nativeOperands = operands.filter(
        (arg) => !/^\/[a-z]+(?::.*)?$/i.test(operandValue(arg)),
      );
      if (nativeOperands[0]) {
        pushOperand(nativeOperands[0], 'read');
        if (head === 'robocopy' && args.some((arg) => /^\/(?:mov|move)$/i.test(arg))) {
          pushOperand(nativeOperands[0], 'delete');
        }
      }
      if (nativeOperands[1]) pushOperand(nativeOperands[1], 'write');
      continue;
    }

    if (READ_PATH_COMMANDS.has(head)) {
      for (const target of collectPathArgs(args)) {
        intents.push({ path: target, action: 'read' });
      }
      continue;
    }

    if (SEARCH_PATH_COMMANDS.has(head)) {
      intents.push(...extractSearchPathIntents(args));
      continue;
    }

    if (head === 'rm') {
      for (const target of collectPathArgs(operands, retainDynamic)) {
        pushOperand(target, 'delete');
      }
      continue;
    }

    if (['tee', 'touch', 'mkdir'].includes(head)) {
      for (const target of collectPathArgs(operands, retainDynamic)) {
        pushOperand(target, 'write');
      }
      continue;
    }

    if (head === 'cp' || head === 'mv') {
      const targetDir = extractTargetDirectoryFlag(operands, retainDynamic);
      const positional = collectPathArgs(operands, retainDynamic);

      const sources = targetDir
        ? positional.filter((entry) => entry !== targetDir)
        : positional.slice(0, -1);
      for (const source of sources) {
        pushOperand(source, 'read');
        if (head === 'mv') {
          pushOperand(source, 'delete');
        }
      }
      if (targetDir) {
        pushOperand(targetDir, 'write');
      } else if (positional.length >= 2) {
        pushOperand(positional[positional.length - 1]!, 'write');
      }
      continue;
    }

    if (head === 'sed') {
      const positional: Array<string | ShellToken> = [];
      let scriptFromFlag = false;
      let inPlace = false;
      for (let index = 0; index < args.length; index++) {
        const token = args[index] ?? '';
        if (isRedirectOperatorToken(token)) {
          index++;
          continue;
        }
        if (token.startsWith('-') && token !== '-') {
          if (token === '--in-place' || token.startsWith('--in-place=')) {
            inPlace = true;
            continue;
          }
          if (token === '-f' || token === '--file') {
            const value = args[++index];
            if (value && isStaticPathToken(value)) intents.push({ path: value, action: 'read' });
            scriptFromFlag = true;
            continue;
          }
          if (token.startsWith('--file=')) {
            const value = token.slice('--file='.length);
            if (isStaticPathToken(value)) intents.push({ path: value, action: 'read' });
            scriptFromFlag = true;
            continue;
          }
          if (token === '-e' || token === '--expression') {
            index++;
            scriptFromFlag = true;
            continue;
          }
          if (token.startsWith('--expression=')) {
            scriptFromFlag = true;
            continue;
          }

          if (token[1] !== '-') {
            for (let cursor = 1; cursor < token.length; cursor++) {
              const opt = token[cursor];
              if (opt === 'i') {
                inPlace = true;
                break;
              }
              if (opt === 'e') {
                scriptFromFlag = true;
                if (cursor === token.length - 1) index++;
                break;
              }
              if (opt === 'f') {
                scriptFromFlag = true;
                const value = cursor === token.length - 1 ? args[++index] : token.slice(cursor + 1);
                if (value && isStaticPathToken(value))
                  intents.push({ path: value, action: 'read' });
                break;
              }
            }
            continue;
          }
          continue;
        }
        if (isStaticPathToken(token, retainDynamic)) positional.push(operands[index] ?? token);
      }
      if (inPlace) {
        const targets = scriptFromFlag ? positional : positional.slice(1);
        for (const target of targets) {
          pushOperand(target, 'write');
        }
      }
      continue;
    }

    if (EXECUTE_SHELLS.has(head)) {
      const script = extractShellScriptPath(args);
      if (script) intents.push({ path: script, action: 'execute' });
    }
  }
  return intents;
}

function skipEnvPrefixes(tokens: readonly string[]): number {
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? '')) index++;
  if (tokens[index] === 'env') {
    index += 1;
    while (
      index < tokens.length &&
      (tokens[index]?.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? ''))
    ) {
      index++;
    }
  }
  return index;
}

function normalizeCommandToken(token: string | undefined): string | undefined {
  if (!token) return undefined;
  if (token.startsWith('/')) return token.split('/').pop() ?? token;

  return token.replace(/\.exe$/i, '');
}

function operandValue(operand: string | ShellToken): string {
  return typeof operand === 'string' ? operand : operand.value;
}

function sliceOperand(operand: string | ShellToken, start: number): string | ShellToken {
  return typeof operand === 'string'
    ? operand.slice(start)
    : {
        ...operand,
        value: operand.value.slice(start),
      };
}

function collectPathArgs<T extends string | ShellToken>(
  tokens: readonly T[],
  retainDynamic = false,
): T[] {
  const positional: T[] = [];
  let afterDoubleDash = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = operandValue(tokens[index] ?? '');
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (!afterDoubleDash && isRedirectOperatorToken(token)) {
      index++;
      continue;
    }
    if (!afterDoubleDash && token.startsWith('-')) {
      continue;
    }
    if (!isStaticPathToken(token, retainDynamic)) {
      continue;
    }
    positional.push(tokens[index]!);
  }
  return positional;
}

function extractSearchPathIntents(args: readonly string[]): PathCapabilityIntent[] {
  const readPaths: string[] = [];
  const positionals: string[] = [];
  let patternFromFlag = false;

  let noInlinePattern = false;
  let afterDoubleDash = false;
  for (let index = 0; index < args.length; index++) {
    const token = args[index] ?? '';
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && isRedirectOperatorToken(token)) {
      index++;
      continue;
    }
    if (!afterDoubleDash && token.startsWith('-') && token !== '-') {
      if (token === '--files' || token === '--type-list') {
        noInlinePattern = true;
        continue;
      }

      if (token === '--ignore-file' || token === '--exclude-from') {
        const value = args[++index];
        if (value && isStaticPathToken(value)) readPaths.push(value);
        continue;
      }
      if (token.startsWith('--ignore-file=') || token.startsWith('--exclude-from=')) {
        const value = token.slice(token.indexOf('=') + 1);
        if (isStaticPathToken(value)) readPaths.push(value);
        continue;
      }

      if (token === '-f' || token === '--file') {
        const value = args[++index];
        if (value && isStaticPathToken(value)) readPaths.push(value);
        patternFromFlag = true;
        continue;
      }
      if (token.startsWith('--file=')) {
        const value = token.slice('--file='.length);
        if (isStaticPathToken(value)) readPaths.push(value);
        patternFromFlag = true;
        continue;
      }

      if (token[1] !== '-') {
        const fIndex = token.indexOf('f', 1);
        const eIndex = token.indexOf('e', 1);
        if (fIndex !== -1 || eIndex !== -1) {
          const isFile = fIndex !== -1 && (eIndex === -1 || fIndex < eIndex);
          const flagIndex = isFile ? fIndex : eIndex;
          patternFromFlag = true;
          const value = flagIndex === token.length - 1 ? args[++index] : token.slice(flagIndex + 1);

          if (isFile && value && isStaticPathToken(value)) readPaths.push(value);
          continue;
        }
      }

      if (token === '--regexp') {
        index++;
        patternFromFlag = true;
        continue;
      }
      if (token.startsWith('--regexp=')) {
        patternFromFlag = true;
        continue;
      }

      continue;
    }

    positionals.push(token);
  }

  const searchFiles = patternFromFlag || noInlinePattern ? positionals : positionals.slice(1);
  return [...readPaths, ...searchFiles]
    .filter((filePath) => isStaticPathToken(filePath))
    .map((filePath) => ({
      path: filePath,
      action: 'read' as const,
    }));
}

function isRedirectOperatorToken(token: string): boolean {
  return /^(?:[0-9]+|&)?(?:<<<|<<|<|>>|>)\|?$/.test(token);
}

function extractTargetDirectoryFlag(
  args: readonly (string | ShellToken)[],
  retainDynamic = false,
): string | ShellToken | undefined {
  for (let index = 0; index < args.length; index++) {
    const entry = args[index] ?? '';
    const arg = operandValue(entry);
    if (arg === '--') break;
    if (arg === '-t' || arg === '--target-directory') {
      const value = args[index + 1];
      return value && isStaticPathToken(operandValue(value), retainDynamic) ? value : undefined;
    }
    if (arg.startsWith('--target-directory=')) {
      const value = sliceOperand(entry, '--target-directory='.length);
      return value && isStaticPathToken(operandValue(value), retainDynamic) ? value : undefined;
    }

    if (arg.length > 1 && arg[0] === '-' && arg[1] !== '-') {
      const tIndex = arg.indexOf('t', 1);
      if (tIndex !== -1) {
        if (tIndex === arg.length - 1) {
          const value = args[index + 1];
          return value && isStaticPathToken(operandValue(value), retainDynamic) ? value : undefined;
        }
        const value = sliceOperand(entry, tIndex + 1);
        return isStaticPathToken(operandValue(value), retainDynamic) ? value : undefined;
      }
    }
  }
  return undefined;
}

function isStaticPathToken(token: string, retainDynamic = false): boolean {
  if (!token) return false;
  if (token.startsWith('<') || token.startsWith('>')) return false;
  if (!retainDynamic && (token.includes('$') || token.includes('`'))) return false;
  return true;
}

function maskHeredocBodies(subcommand: string): string {
  const ranges = findHeredocBodyRanges(subcommand);
  if (ranges.length === 0) return subcommand;
  const chars = subcommand.split('');
  for (const range of ranges) {
    for (let index = range.start; index < range.end && index < chars.length; index++) {
      if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' ';
    }
  }
  return chars.join('');
}

function extractShellScriptPath(tokens: readonly string[]): string | undefined {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? '';
    if (!token) {
      index++;
      continue;
    }
    if (token === '--') {
      index++;
      continue;
    }
    if (token === '-c' || token === '--command') return undefined;
    if (token.startsWith('-')) {
      index++;
      continue;
    }
    if (!isLikelyLocalPath(token)) return undefined;
    return token;
  }
  return undefined;
}

function extractRedirectIntents(command: string, retainDynamic = false): PathCapabilityIntent[] {
  const intents: PathCapabilityIntent[] = [];
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let index = 0; index < command.length; index++) {
    const ch = command[index] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    const next = command[index + 1] ?? '';
    if (ch === '<' && next === '<') {
      index += command[index + 2] === '<' ? 2 : 1;
      continue;
    }
    if (ch === '<') {
      const target = readRedirectTarget(command, skipWhitespace(command, index + 1));

      if (isLikelyLocalPath(target) && isStaticPathToken(target) && !isDiscardSinkTarget(target)) {
        intents.push({ path: target, action: 'read' });
      }
      continue;
    }
    if (ch === '>' || (ch === '&' && next === '>')) {
      let start = index + 1;
      if (ch === '>' && next === '>') start = index + 2;
      if (ch === '>' && next === '|') start = index + 2;
      if (ch === '&' && next === '>') start = command[index + 2] === '>' ? index + 3 : index + 2;
      let word: ShellToken | undefined;
      const target = readRedirectTarget(
        command,
        skipWhitespace(command, start),
        retainDynamic
          ? (raw) => {
              word = shellTokenizeWithMetadata(raw, true)[0];
            }
          : undefined,
      );

      if (
        (retainDynamic || isLikelyLocalPath(target)) &&
        isStaticPathToken(target, retainDynamic) &&
        !isDiscardSinkTarget(target)
      ) {
        intents.push({
          path: word?.value ?? target,
          action: 'write',
          ...(word?.pathSyntax ? { pathSyntax: word.pathSyntax } : {}),
        });
      }
      continue;
    }
  }

  return intents;
}

function skipWhitespace(command: string, index: number): number {
  let cursor = index;
  while (cursor < command.length && /\s/.test(command[cursor] ?? '')) cursor++;
  return cursor;
}

function readRedirectTarget(
  command: string,
  start: number,
  capture?: (raw: string) => void,
): string {
  let index = start;
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  if (command[index] === '&') return '';

  while (index < command.length) {
    const ch = command[index] ?? '';
    if (escaped) {
      out += ch;
      escaped = false;
      index++;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      index++;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      index++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      index++;
      continue;
    }
    if (
      !inSingle &&
      !inDouble &&
      (/\s/.test(ch) || ch === '|' || ch === ';' || ch === '&' || ch === '<' || ch === '>')
    ) {
      break;
    }
    out += ch;
    index++;
  }
  capture?.(command.slice(start, index));
  return out;
}
