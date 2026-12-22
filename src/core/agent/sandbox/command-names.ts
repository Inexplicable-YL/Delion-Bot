const separators = new Set(['|', '&', ';', '\n']);
const substitution = /`|\$\(|[<>]\(/;
const shells = {
  bash: {
    quotes: new Set(['"', "'"]),
    escape: '\\',
    expansion: '$',
    unquotedSpecial: /[<>(){}~$]/,
  },
  powershell: {
    quotes: new Set(['"', "'"]),
    escape: '`',
    expansion: '$',
    unquotedSpecial: /[<>(){}~$@#,]/,
  },
  cmd: {
    quotes: new Set(['"']),
    escape: '^',
    expansion: '%',
    unquotedSpecial: /[<>()%]/,
  },
};
export type Shell = keyof typeof shells;
interface Word {
  text: string;
  plain: boolean;
  special: boolean;
}

function commandWords(command: string, shell: Shell, operators?: ('&&' | '|')[]): Word[][] | null {
  if (operators && substitution.test(command)) return null;
  const { quotes, escape, expansion, unquotedSpecial } = shells[shell];
  const segments: Word[][] = [[]];
  let word = '';
  let literal = false;
  let special = false;
  let quote: string | null = null;
  let escaped = false;
  let previous = '';

  const finishWord = () => {
    if (word || literal) segments.at(-1)!.push({ text: word, plain: !literal, special });
    word = '';
    literal = false;
    special = false;
  };

  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    const before = previous;
    previous = char;
    if (escaped) {
      escaped = false;
      literal = true;
      if (char !== '\n') word += char;
    } else if (quote) {
      if (char === quote) quote = null;
      else {
        special ||= quote === '"' && char === expansion && !(operators && shell === 'cmd');
        word += char;
      }
    } else if (char === escape) {
      escaped = true;
    } else if (quotes.has(char)) {
      quote = char;
      literal = true;
    } else if (shell === 'bash' && char === '#' && !word && !literal) {
      return null;
    } else if (separators.has(char) && !(char === '&' && (before === '>' || before === '<'))) {
      if (operators) {
        if (char === '&' && command[i + 1] === '&') {
          operators.push('&&');
          i++;
        } else if (char === '|') operators.push('|');
        else return null;
      }
      finishWord();
      segments.push([]);
    } else if (/\s/.test(char)) {
      finishWord();
    } else {
      special ||=
        (unquotedSpecial.test(char) && !(operators && shell === 'cmd' && char === '%')) ||
        (shell === 'bash' &&
          /[*?[]/.test(char) &&
          (operators !== undefined || !word.includes('/') || word.endsWith('/.')));
      word += char;
    }
  }
  if (quote || escaped) return null;
  finishWord();
  return segments;
}

export function commandSegments(command: string, shell: Shell): string[][] {
  const parts = commandWords(command, shell);
  return parts?.filter((words) => words.length).map((words) => words.map(({ text }) => text)) ?? [];
}

export function literalCommands(command: string, shell: Shell): string[][] | null {
  const plan = literalPipelines(command, shell);
  return plan?.every((pipeline) => pipeline.length === 1) ? plan.map(([tokens]) => tokens!) : null;
}

export function literalPipelines(command: string, shell: Shell): string[][][] | null {
  if (
    (shell === 'powershell' && /[#$@`{}()[\],]/.test(command)) ||
    /[\r\n]/.test(command) ||
    (shell === 'cmd' && /[!^]/.test(command))
  )
    return null;
  const operators: ('&&' | '|')[] = [];
  const segments = commandWords(command, shell, operators);
  if (
    !segments ||
    segments.length > 12 ||
    segments.some((words) => !words.length || words.some(({ special }) => special))
  )
    return null;
  const pipelines: string[][][] = [[]];
  for (const [index, words] of segments.entries()) {
    if (operators[index - 1] === '&&') pipelines.push([]);
    pipelines.at(-1)!.push(words.map(({ text }) => text));
  }
  return pipelines;
}
