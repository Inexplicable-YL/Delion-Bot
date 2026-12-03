const separators = new Set(['|', '&', ';', '\n']);
const substitution = /`|\$\(|[<>]\(/;
const shells = {
  bash: {
    quotes: new Set(['"', "'"]),
    escape: '\\',
    expansion: '$',
    unquotedSpecial: /[<>(){}~$]/,
    readOnly: new Set([
      'cat',
      'head',
      'tail',
      'wc',
      'ls',
      'pwd',
      'echo',
      'printf',
      'grep',
      'egrep',
      'fgrep',
      'find',
      'stat',
      'du',
      'diff',
      'cmp',
      'cut',
      'tr',
      'nl',
      'tac',
      'sort',
      'uniq',
      'basename',
      'dirname',
      'realpath',
      'which',
      'uname',
      'whoami',
    ]),
    discardedOutput: /^\d?>(&\d|\/dev\/null)$/,
    absolutePath: /^[/~]/,
  },
  cmd: {
    quotes: new Set(['"']),
    escape: '^',
    expansion: '%',
    unquotedSpecial: /[<>()%]/,
    readOnly: new Set(['dir', 'type', 'find', 'findstr', 'where', 'tree', 'echo']),
    discardedOutput: /^\d?>(&\d|nul)$/i,
    absolutePath: /^\\|:|^\/(?![a-z?]$)/i,
  },
};
const findActions = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);
type Shell = keyof typeof shells;
interface Word {
  text: string;
  plain: boolean;
  special: boolean;
}

function commandWords(command: string, shell: Shell, operators?: ('&&' | '|')[]): Word[][] | null {
  if (substitution.test(command)) return null;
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
          (operators !== undefined || !word.includes('/') || /\/\.$/.test(word)));
      word += char;
    }
  }
  if (quote || escaped) return null;
  finishWord();
  return segments;
}

export function readOnlyCommand(
  command: string,
  shell: Shell,
  virtualRoots: readonly string[],
): boolean {
  if (/\r/.test(command) || (shell === 'cmd' && /[\n^!]/.test(command))) return false;
  const segments = commandWords(command, shell);
  const { readOnly, discardedOutput, absolutePath } = shells[shell];
  return Boolean(
    segments?.some((words) => words.length) &&
    segments.every((words) => {
      const [program, ...args] = words;
      if (!program) return true;
      const name = shell === 'cmd' ? program.text.toLowerCase() : program.text;
      if (program.special || !readOnly.has(name)) return false;
      const values = args.filter(({ text, plain }) => !(plain && discardedOutput.test(text)));
      const endOfOptions = values.findIndex(({ text }) => text === '--');
      const operands = values.filter(
        ({ text }, index) => !text.startsWith('-') || (endOfOptions >= 0 && index > endOfOptions),
      );
      return (
        values.every(
          ({ text, special }) =>
            !special &&
            !text.includes('..') &&
            !(text.startsWith('-') && /[\\/]/.test(text)) &&
            (!absolutePath.test(text) ||
              virtualRoots.some(
                (root) =>
                  text === root || text.startsWith(`${root}/`) || text.startsWith(`${root}\\`),
              )),
        ) &&
        !(name === 'find' && values.some(({ text }) => findActions.has(text))) &&
        !(name === 'find' && values.some(({ text }) => /^-files0-from|^-[HL]$/.test(text))) &&
        !(name === 'printf' && values[0]?.text.startsWith('-v')) &&
        !(name === 'sort' && values.some(({ text }) => /^-[^-]*[oT]|^--c?o|^--te/.test(text))) &&
        !(['sort', 'wc'].includes(name) && values.some(({ text }) => /^--f/.test(text))) &&
        !(name === 'uniq' && operands.length > 1)
      );
    }),
  );
}

export function literalCommands(command: string, shell: Shell): string[][] | null {
  const plan = literalPipelines(command, shell);
  return plan?.every((pipeline) => pipeline.length === 1) ? plan.map(([tokens]) => tokens!) : null;
}

export function literalPipelines(command: string, shell: Shell): string[][][] | null {
  if (/[\r\n]/.test(command) || (shell === 'cmd' && /[!^]/.test(command))) return null;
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
