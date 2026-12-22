export function parseScriptPlainCommands(script: string): string[][] | undefined {
  if (containsForbiddenConstruct(script)) return undefined;

  const segments = splitTopLevelSegments(script);
  if (segments === undefined) return undefined;
  if (segments.length === 0) return undefined;

  const commands: string[][] = [];
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) return undefined;
    const words = parsePlainCommandWords(trimmed);
    if (!words || words.length === 0) return undefined;
    if (isAssignmentPrefix(words[0]!)) return undefined;
    commands.push(words);
  }
  return commands;
}

function containsForbiddenConstruct(script: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!;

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

    if (inSingle) continue;

    if (ch === '$') return true;

    if (ch === '`') return true;

    if (inDouble) continue;

    if ('><*?[]#~'.includes(ch)) return true;

    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') return true;

    if (ch === '&' && script[i + 1] !== '&' && script[i - 1] !== '&') return true;
  }

  if (inSingle || inDouble || escaped) return true;
  return false;
}

function splitTopLevelSegments(script: string): string[] | undefined {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const pushSegment = (): boolean => {
    if (current.trim().length === 0) return false;
    segments.push(current);
    current = '';
    return true;
  };

  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!;
    const next = script[i + 1];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (inSingle || inDouble) {
      current += ch;
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (!pushSegment()) return undefined;
      i += 1;
      continue;
    }

    if (ch === '|' || ch === ';') {
      if (!pushSegment()) return undefined;
      continue;
    }

    current += ch;
  }

  if (current.trim().length === 0) {
    return segments.length > 0 ? undefined : [];
  }
  segments.push(current);
  return segments;
}

function parsePlainCommandWords(command: string): string[] | undefined {
  const words: string[] = [];
  let current = '';
  let hasToken = false;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const flush = (): void => {
    if (hasToken) {
      words.push(current);
    }
    current = '';
    hasToken = false;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;

    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && isWhitespace(ch)) {
      flush();
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (inSingle || inDouble || escaped) return undefined;
  flush();
  return words;
}

function isAssignmentPrefix(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

function isWhitespace(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code === 32 || (code >= 9 && code <= 13);
}
