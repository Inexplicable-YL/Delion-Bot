import { shellTokenizeWithMetadata } from './shell-tokenize';

export function consumeShellWrapperPrefix(tokens: readonly string[], startIdx: number): number {
  let i = startIdx;
  for (let strips = 0; strips < 4 && i < tokens.length; strips++) {
    const head = tokens[i];
    if (!head) return i;

    const exe = head[0] === '/' ? (head.split('/').pop() ?? head) : head;
    let next: number | undefined;
    switch (exe.toLowerCase()) {
      case 'xargs':
        next = consumeXargsPrefix(tokens, i);
        break;
      case 'nohup':
        next = i + 1;
        break;
      case 'setsid':
        next = consumeValuedShortFlagPrefix(tokens, i + 1, /^$/);
        break;
      case 'command':
        next = consumeCommandBuiltinPrefix(tokens, i);
        break;
      case 'nice':
        next = consumeNicePrefix(tokens, i);
        break;
      case 'timeout':
        next = consumeTimeoutPrefix(tokens, i);
        break;
      case 'parallel':
        next = consumeValuedShortFlagPrefix(tokens, i + 1, PARALLEL_VALUED_SHORT);
        break;
      case 'watch':
        next = consumeValuedShortFlagPrefix(tokens, i + 1, WATCH_VALUED_SHORT);
        break;
      default:
        return i;
    }
    if (next === undefined || next <= i || next >= tokens.length) return i;
    i = next;
  }
  return i;
}

export function consumeBashExecutionPrefix(tokens: readonly string[]): number {
  let start = 0;
  for (let depth = 0; depth < 8; depth++) {
    const next = consumeShellWrapperPrefix(tokens, consumeEnvVarPrefix(tokens, start));
    if (next !== start) {
      start = next;
      continue;
    }
    if (tokens[start] === 'builtin') {
      start++;
      continue;
    }
    if (tokens[start] !== 'exec') return start;
    start++;
    while (tokens[start]?.startsWith('-')) {
      const flag = tokens[start++]!;
      if (flag === '--') break;
      if (/^-[cl]*a$/u.test(flag)) start++;
    }
  }
  return start;
}

const XARGS_VALUED_SHORT = /^-[dEILnPs]$/;
const WATCH_VALUED_SHORT = /^-n$/;
const PARALLEL_VALUED_SHORT = /^-[dEIjLNnPs]$/;

function consumeXargsPrefix(tokens: readonly string[], startIdx: number): number | undefined {
  return consumeValuedShortFlagPrefix(tokens, startIdx + 1, XARGS_VALUED_SHORT);
}

function consumeCommandBuiltinPrefix(
  tokens: readonly string[],
  startIdx: number,
): number | undefined {
  let j = startIdx + 1;
  while (j < tokens.length) {
    const t = tokens[j] ?? '';
    if (t === '-v' || t === '-V' || t === '--help' || t === '--version') return undefined;
    if (t === '-p') {
      j++;
      continue;
    }
    if (t === '--') {
      j++;
      break;
    }
    break;
  }
  return j;
}

function consumeNicePrefix(tokens: readonly string[], startIdx: number): number | undefined {
  let j = startIdx + 1;
  while (j < tokens.length) {
    const t = tokens[j] ?? '';
    if (t === '--') {
      j++;
      break;
    }
    if (t === '-n' && /^-?\d+$/.test(tokens[j + 1] ?? '')) {
      j += 2;
      continue;
    }
    if (/^-\d+$/.test(t)) {
      j++;
      continue;
    }
    if (/^--adjustment(?:=|$)/.test(t)) {
      if (t.includes('=')) j++;
      else if (/^-?\d+$/.test(tokens[j + 1] ?? '')) j += 2;
      else return undefined;
      continue;
    }
    break;
  }
  return j;
}

function consumeTimeoutPrefix(tokens: readonly string[], startIdx: number): number | undefined {
  let j = startIdx + 1;
  while (j < tokens.length) {
    const t = tokens[j] ?? '';
    if (!t.startsWith('-')) break;
    if (t === '-k' || t === '--kill-after' || t === '-s' || t === '--signal') {
      j += 2;
      continue;
    }
    if (t === '--preserve-status' || t === '--foreground' || t === '-v' || t === '--verbose') {
      j++;
      continue;
    }
    return undefined;
  }

  const dur = tokens[j] ?? '';
  if (!/^(?:inf|infinity|\d+(?:\.\d+)?[smhd]?(?:\d+[smhd])*)$/i.test(dur)) return undefined;
  return j + 1;
}

function consumeValuedShortFlagPrefix(
  tokens: readonly string[],
  startIdx: number,
  valuedShort: RegExp,
): number | undefined {
  let j = startIdx;
  while (j < tokens.length) {
    const t = tokens[j] ?? '';
    if (t === '--') {
      j++;
      break;
    }
    if (!t.startsWith('-')) break;
    if (valuedShort.test(t)) j += 2;
    else j++;
  }
  return j;
}

export function consumeEnvVarPrefix(tokens: readonly string[], startIdx: number): number {
  let i = startIdx;

  while (i < tokens.length) {
    const t = tokens[i] ?? '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) break;
    i++;
  }

  if (tokens[i] === 'env') {
    let j = i + 1;
    if (tokens[j] === '-i') j++;
    if (tokens[j] === '--') j++;
    while (j < tokens.length) {
      const t = tokens[j] ?? '';
      if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) break;
      j++;
    }

    if (j < tokens.length) {
      i = j;
    }
  }
  return i;
}

export function unwrapCommandWrappers(command: string): string[] {
  return unwrapShellCommandWrappers(command, false);
}

export function unwrapBashCommandWrappers(command: string): string[] {
  return unwrapShellCommandWrappers(command, true);
}

function unwrapShellCommandWrappers(command: string, stopAtWindowsShell: boolean): string[] {
  const cmd = command.trim();
  const candidates: string[] = [cmd];

  const MAX_UNWRAP_DEPTH = 4;
  const worklist: Array<{ cmd: string; depth: number }> = [{ cmd, depth: 0 }];
  while (worklist.length > 0) {
    const item = worklist.shift();
    if (!item) break;
    if (item.depth >= MAX_UNWRAP_DEPTH) continue;
    const before = candidates.length;
    unwrapOneLevel(item.cmd, candidates, stopAtWindowsShell);
    for (let idx = before; idx < candidates.length; idx += 1) {
      const next = candidates[idx];
      if (next) worklist.push({ cmd: next, depth: item.depth + 1 });
    }
  }
  return candidates;
}

function unwrapOneLevel(cmd: string, candidates: string[], stopAtWindowsShell = false): void {
  pushBashCInner(cmd, candidates, stopAtWindowsShell);
  if (!stopAtWindowsShell) pushWindowsShellInner(cmd, candidates);

  const shellTokens = shellTokenizeWithMetadata(cmd);
  const tokens = shellTokens.map((t) => t.value);
  if (tokens.length > 0) {
    const innerIdx = consumeShellWrapperPrefix(tokens, consumeEnvVarPrefix(tokens, 0));
    if (innerIdx > 0 && innerIdx < tokens.length) {
      const innerStartMeta = shellTokens[innerIdx];
      const stripped = innerStartMeta ? cmd.slice(innerStartMeta.start).trim() : '';
      if (stripped && !candidates.includes(stripped)) {
        candidates.push(stripped);
        pushBashCInner(stripped, candidates, stopAtWindowsShell);
        if (!stopAtWindowsShell) pushWindowsShellInner(stripped, candidates);
      }
    }
  }
}

const POSIX_SHELL_NAMES: ReadonlySet<string> = new Set([
  'bash',
  'sh',
  'zsh',
  'dash',
  'ksh',
  'fish',
]);

function pushBashCInner(cmd: string, candidates: string[], posixPayload = false): void {
  const payload = readBashInlineScript(cmd, posixPayload);
  if (!payload || (posixPayload && payload.dynamic)) return;
  const script = posixPayload ? payload.script : payload.rawScript;
  if (script && !candidates.includes(script)) candidates.push(script);
}

export function readBashInlineScript(
  cmd: string,
  posixPayload = true,
): { script: string; rawScript: string; dynamic: boolean } | undefined {
  const shellTokens = shellTokenizeWithMetadata(cmd, true);
  const tokens = shellTokens.map((t) => t.value);
  if (tokens.length < 2) return;

  let head = posixPayload ? consumeBashExecutionPrefix(tokens) : 0;
  if ((tokens[head] ?? '').toLowerCase() === 'sudo') head++;
  if (head >= tokens.length) return;

  if (posixPayload && tokens[head] === 'eval') {
    const args = shellTokens.slice(head + (tokens[head + 1] === '--' ? 2 : 1));
    const script = args.map((token) => token.value).join(' ');
    return {
      script,
      rawScript: script,
      dynamic: args.some((token) => token.pathSyntax?.dynamic === true),
    };
  }

  const headBasename = (tokens[head]?.split(/[\\/]/).pop() ?? '')
    .replace(/\.exe$/i, '')
    .toLowerCase();

  let cFlagIdx: number;
  if (headBasename === 'busybox') {
    const nextTok = (tokens[head + 1] ?? '').toLowerCase();
    if (!POSIX_SHELL_NAMES.has(nextTok)) return;
    cFlagIdx = head + 2;
  } else if (POSIX_SHELL_NAMES.has(headBasename)) {
    cFlagIdx = head + 1;
  } else {
    return;
  }
  if (cFlagIdx >= tokens.length - 1) return;

  while (cFlagIdx < tokens.length - 1) {
    const flag = tokens[cFlagIdx] ?? '';
    if (flag === '--' || !flag.startsWith('-')) return;
    if (/^-[^-]*c/u.test(flag)) break;
    cFlagIdx += /^(?:-[^-]*[oO]|--rcfile|--init-file)$/u.test(flag) ? 2 : 1;
  }
  if (cFlagIdx >= tokens.length - 1) return;

  const payloadIdx = cFlagIdx + 1;
  const payloadMeta = shellTokens[payloadIdx];
  if (!payloadMeta) return;
  let rest = cmd.slice(payloadMeta.start, payloadMeta.end).trim();
  if (rest.length >= 2) {
    const first = rest[0];
    const last = rest[rest.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      rest = rest.slice(1, -1);
    }
  }
  rest = rest.trim();
  return {
    script: payloadMeta.value.trim(),
    rawScript: rest,
    dynamic: payloadMeta.pathSyntax?.dynamic === true,
  };
}

const PS_BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  '-noprofile',
  '-noninteractive',
  '-nologo',
  '-noexit',
  '-sta',
  '-mta',
]);

function pushWindowsShellInner(cmd: string, candidates: string[]): void {
  const shellTokens = shellTokenizeWithMetadata(cmd);
  const tokens = shellTokens.map((t) => t.value);
  if (tokens.length < 3) return;

  const headMeta = shellTokens[0];
  const headRaw = headMeta ? cmd.slice(headMeta.start, headMeta.end) : (tokens[0] ?? '');

  const headForBasename = (() => {
    if (headRaw.length >= 2) {
      const first = headRaw[0];
      const last = headRaw[headRaw.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        return headRaw.slice(1, -1);
      }
    }
    return headRaw;
  })();

  const headBasename = headForBasename.split(/[\\/]/).pop() ?? headForBasename;
  const headLower = headBasename.toLowerCase();

  const isCmdExe = headLower === 'cmd' || headLower === 'cmd.exe';
  const isPwsh =
    headLower === 'powershell' ||
    headLower === 'powershell.exe' ||
    headLower === 'pwsh' ||
    headLower === 'pwsh.exe';
  if (!isCmdExe && !isPwsh) return;

  let i = 1;
  let commandFlag: 'plain' | 'encoded' | undefined;
  while (i < tokens.length) {
    const tok = tokens[i] ?? '';
    if (isCmdExe) {
      const tokLower = tok.toLowerCase();

      if (tokLower === '/c' || tokLower === '/k') {
        commandFlag = 'plain';
        i++;
        break;
      }
      if (tok.startsWith('/')) {
        i++;
        continue;
      }

      return;
    }

    const tokLower = tok.toLowerCase();
    if (tokLower === '-command' || tokLower === '-c') {
      commandFlag = 'plain';
      i++;
      break;
    }
    if (
      tokLower === '-e' ||
      tokLower === '-ec' ||
      (tokLower.length >= 4 &&
        tokLower.startsWith('-enc') &&
        'encodedcommand'.startsWith(tokLower.slice(1)))
    ) {
      commandFlag = 'encoded';
      i++;
      break;
    }
    if (tok.startsWith('-')) {
      if (PS_BOOLEAN_FLAGS.has(tokLower)) {
        i++;
        continue;
      }

      const nextTok = tokens[i + 1] ?? '';
      if (nextTok && !nextTok.startsWith('-')) {
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    commandFlag = 'plain';
    break;
  }
  if (commandFlag === undefined || i >= tokens.length) return;

  if (commandFlag === 'encoded') {
    const encodedTokenMeta = shellTokens[i];
    if (!encodedTokenMeta) return;
    let encodedRaw = cmd.slice(encodedTokenMeta.start, encodedTokenMeta.end).trim();
    if (encodedRaw.length >= 2) {
      const first = encodedRaw[0];
      const last = encodedRaw[encodedRaw.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        encodedRaw = encodedRaw.slice(1, -1);
      }
    }
    if (!encodedRaw) return;

    const decoded = decodeEncodedCommand(encodedRaw);
    for (const s of decoded) {
      if (s && !candidates.includes(s)) candidates.push(s);
    }
    return;
  }

  const firstPayloadMeta = shellTokens[i];
  const lastPayloadMeta = shellTokens[shellTokens.length - 1];
  let rawPayload: string;
  if (firstPayloadMeta && lastPayloadMeta) {
    let slice = cmd.slice(firstPayloadMeta.start, lastPayloadMeta.end);
    if (i === shellTokens.length - 1 && slice.length >= 2) {
      const first = slice[0];
      const last = slice[slice.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        slice = slice.slice(1, -1);
      }
    }
    rawPayload = slice.trim();
  } else {
    rawPayload = tokens.slice(i).join(' ').trim();
  }
  if (!rawPayload) return;
  if (!candidates.includes(rawPayload)) candidates.push(rawPayload);

  if (isCmdExe && firstPayloadMeta) {
    const firstPayload = cmd.slice(firstPayloadMeta.start, firstPayloadMeta.end);
    const trailing = cmd.slice(firstPayloadMeta.end);
    const first = firstPayload[0];
    const last = firstPayload[firstPayload.length - 1];
    const isQuoted =
      firstPayload.length >= 2 &&
      ((first === '"' && last === '"') || (first === "'" && last === "'"));
    const hasSupportedDescriptorRedirect =
      /^\s+(?:2>&1|1>&2|\*>&1)(?:\s*;|\s*$)/.test(trailing) || /^\s+(?:1|2|\*)\s*$/.test(trailing);
    if (isQuoted && hasSupportedDescriptorRedirect) {
      const redirectedPayload = firstPayload.slice(1, -1).trim();
      if (redirectedPayload && !candidates.includes(redirectedPayload)) {
        candidates.push(redirectedPayload);
      }
    }
  }

  const unescaped = stripEscapedQuotes(rawPayload);
  if (unescaped && unescaped !== rawPayload && !candidates.includes(unescaped)) {
    candidates.push(unescaped);
  }
}

function stripEscapedQuotes(s: string): string | undefined {
  const t = s.trim();
  if (t.length < 4) return undefined;
  if (t.startsWith('\\"') && t.endsWith('\\"')) return t.slice(2, -2).trim() || undefined;
  if (t.startsWith("\\'") && t.endsWith("\\'")) return t.slice(2, -2).trim() || undefined;
  return undefined;
}

function decodeEncodedCommand(payload: string): string[] {
  let raw = payload.trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1);
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(raw) || raw.length % 4 !== 0) return [];
  const buf = Buffer.from(raw, 'base64');
  return [...new Set([buf.toString('utf16le'), buf.toString('utf8')].filter(Boolean))];
}
