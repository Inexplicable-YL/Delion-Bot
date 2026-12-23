import { wildcard } from '../../protocol/hook-matching';
import { commandSegments, literalCommands, type Shell } from '../sandbox/command-names';

const assignment = /^[a-z_]\w*=/i;
const interpreters = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd']);
const windowsCommand = /(?:\.exe|\.cmd|\.bat)$/i;

export interface CommandEvidence {
  matched: boolean;
  entire: boolean;
  ambiguous: boolean;
  commands: number;
  matchedCommands: number;
}

function executable(word: string, shell: Shell) {
  const leaf = word.split(/[\\/]/).at(-1) ?? word;
  return shell === 'bash' ? leaf : leaf.toLowerCase().replace(windowsCommand, '');
}

function conditionMatches(pattern: string, command: string) {
  if (!pattern.endsWith(':*')) return wildcard(pattern, command);
  const prefix = pattern.slice(0, -2).trim().toLowerCase();
  const value = command.trim().toLowerCase();
  return prefix.length > 0 && (value === prefix || value.startsWith(prefix + ' '));
}

function withoutAssignments(words: string[]) {
  let start = 0;
  while (start < words.length && assignment.test(words[start]!)) start++;
  return start ? words.slice(start) : words;
}

function wrappedCommand(words: string[], shell: Shell) {
  const name = executable(words[0]!, shell);
  if (name === 'env') {
    let index = 1;
    for (; index < words.length; index++) {
      const arg = words[index]!;
      if (arg === '--') {
        index++;
        break;
      }
      if (arg === '-u' || arg === '--unset' || arg === '-C' || arg === '--chdir') {
        index++;
        continue;
      }
      if (arg.startsWith('-') || assignment.test(arg)) continue;
      break;
    }
    return words.slice(index);
  }
  if (['command', 'exec', 'nohup', 'time', 'sudo', 'doas'].includes(name)) {
    let index = 1;
    while (words[index]?.startsWith('-')) {
      const flag = words[index++]!;
      if (flag === '--') break;
      if (['-u', '-g', '-h', '--user', '--group', '--host'].includes(flag)) index++;
    }
    return words.slice(index);
  }
}

function scriptText(words: string[], shell: Shell) {
  const name = executable(words[0]!, shell);
  if (!interpreters.has(name)) return;
  const nested: Shell =
    name === 'cmd' ? 'cmd' : name === 'powershell' || name === 'pwsh' ? 'powershell' : 'bash';
  const index = words.findIndex(
    (word, i) =>
      i > 0 &&
      (nested === 'cmd'
        ? /^\/[ck]$/i.test(word)
        : nested === 'bash'
          ? /^-[a-z]*c$/.test(word)
          : /^-(?:c|command)$/i.test(word)),
  );
  if (index < 0) return;
  return {
    shell: nested,
    command: nested === 'bash' ? words[index + 1] : words.slice(index + 1).join(' '),
  };
}

function substitutions(command: string, shell: Shell) {
  if (shell === 'cmd') return [];
  const escaped = shell === 'bash' ? '\\' : '`';
  const result: string[] = [];
  let quote = '';
  const stack: { index: number; quote: string }[] = [];
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote === "'") {
      if (char === quote) quote = '';
      continue;
    }
    if (char === escaped) {
      i++;
      continue;
    }
    if (char === '$' && command[i + 1] === '(') {
      stack.push({ index: i + 2, quote });
      i++;
      quote = '';
    } else if (char === ')' && stack.length && !quote) {
      const frame = stack.pop()!;
      result.push(command.slice(frame.index, i));
      quote = frame.quote;
    } else if (shell === 'bash' && char === '`') {
      const end = command.indexOf('`', i + 1);
      if (end === -1) break;
      result.push(command.slice(i + 1, end));
      i = end;
    } else if (char === quote) quote = '';
    else if (!quote && (char === "'" || char === '"')) quote = char;
    if (result.length >= 32) break;
  }
  return result;
}

export function inspectCommand(pattern: string, source: string, shell: Shell): CommandEvidence {
  const literal = literalCommands(source, shell);
  const direct = conditionMatches(pattern, source.trim());
  const segments = commandSegments(source, shell);
  let ambiguous = !segments.length;
  let matchedCommands = 0;
  const nested = substitutions(source, shell).map((command) => ({ command, shell }));
  const commands = segments.length;
  let indirect = false;
  function inspect(tokens: string[], language: Shell) {
    let words = withoutAssignments(tokens);
    if (!words.length) return false;
    let matched = conditionMatches(pattern, words.join(' '));
    for (let depth = 0; words.length && depth < 5; depth++) {
      const name = executable(words[0]!, language);
      if (name !== words[0])
        matched ||= conditionMatches(pattern, [name, ...words.slice(1)].join(' '));
      const wrapper = wrappedCommand(words, language);
      if (!wrapper) {
        const script = scriptText(words, language);
        if (script) {
          indirect = true;
          if (script.command) nested.push({ command: script.command, shell: script.shell });
          else ambiguous = true;
        }
        break;
      }
      indirect = true;
      words = wrapper;
      if (words.length) matched ||= conditionMatches(pattern, words.join(' '));
    }
    return matched;
  }
  for (const words of segments) if (inspect(words, shell)) matchedCommands++;
  let nestedMatch = false;
  for (let i = 0; i < nested.length && i < 32; i++) {
    const item = nested[i]!;
    const parts = commandSegments(item.command, item.shell);
    if (!parts.length) ambiguous = true;
    for (const words of parts) if (inspect(words, item.shell)) nestedMatch = true;
  }
  ambiguous ||=
    nested.length > 32 ||
    (!literal && (/\$[{\w]|<<|>>|[<>]\(/.test(source) || (shell === 'cmd' && /[%!]/.test(source))));
  const entire =
    !!literal &&
    literal.length === 1 &&
    commands === 1 &&
    !ambiguous &&
    !nested.length &&
    !indirect &&
    direct;
  return {
    matched: direct || matchedCommands > 0 || nestedMatch,
    entire,
    ambiguous,
    commands,
    matchedCommands,
  };
}
