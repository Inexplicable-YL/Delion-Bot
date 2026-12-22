import { readBashExpansion, isShellCommentStart, findShellCommentLineEnd } from './bash-expansion';

export interface ShellToken {
  value: string;
  start: number;
  end: number;
  quoted: boolean;
  pathSyntax?: { dynamic: boolean; glob: boolean; expandHome: boolean };
}

export function shellTokenize(input: string): string[] {
  return shellTokenizeWithMetadata(input).map((token) => token.value);
}

export function shellTokenizeWithMetadata(input: string, includePathSyntax = false): ShellToken[] {
  const tokens: ShellToken[] = [];
  let current = '';
  let currentStart: number | undefined;
  let currentQuoted = false;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;
  let previousExpansionEnd = -1;
  let dynamic = false;
  let glob = false;

  const startCurrent = (index: number): void => {
    currentStart ??= index;
  };

  const flushCurrent = (end: number): void => {
    if (current.length > 0) {
      tokens.push({
        value: current,
        start: currentStart ?? end,
        end,
        quoted: currentQuoted,
        ...(includePathSyntax
          ? {
              pathSyntax: {
                dynamic,
                glob,
                expandHome:
                  input[currentStart ?? end] === '~' &&
                  (input[(currentStart ?? end) + 1] === '/' || (currentStart ?? end) + 1 === end),
              },
            }
          : {}),
      });
    }
    current = '';
    currentStart = undefined;
    currentQuoted = false;
    dynamic = false;
    glob = false;
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (
      !escaped &&
      isShellCommentStart(input, i, inSingleQuote, inDoubleQuote, previousExpansionEnd)
    ) {
      flushCurrent(i);
      i = findShellCommentLineEnd(input, i);
      continue;
    }

    if (escaped) {
      startCurrent(i - 1);
      current += ch;
      currentQuoted = true;
      escaped = false;
      continue;
    }

    if (ch === '\\' && !inSingleQuote) {
      const next = input[i + 1];
      if (next === '\n') {
        i += 1;
        continue;
      }
      if (next === '\r' && input[i + 2] === '\n') {
        i += 2;
        continue;
      }
      if (inDoubleQuote && next !== undefined && !['$', '`', '"', '\\'].includes(next)) {
        startCurrent(i);
        current += ch;
        continue;
      }
      startCurrent(i);
      currentQuoted = true;
      escaped = true;
      continue;
    }

    const expansion = !inSingleQuote && readBashExpansion(input, i, !inDoubleQuote);
    if (expansion) {
      startCurrent(i);
      current += input.slice(i, expansion.end);
      dynamic = true;
      previousExpansionEnd = expansion.end;
      i = expansion.end - 1;
      continue;
    }

    if (ch === "'" && !inDoubleQuote) {
      startCurrent(i);
      currentQuoted = true;
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      startCurrent(i);
      currentQuoted = true;
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (isShellWhitespace(ch) && !inSingleQuote && !inDoubleQuote) {
      flushCurrent(i);
      continue;
    }

    startCurrent(i);
    if (!inSingleQuote && (ch === '$' || ch === '`')) dynamic = true;
    if (!inSingleQuote && !inDoubleQuote && /[*?[]/.test(ch)) glob = true;
    current += ch;
  }

  flushCurrent(input.length);

  return tokens;
}

function isShellWhitespace(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code === 32 || (code >= 9 && code <= 13);
}
