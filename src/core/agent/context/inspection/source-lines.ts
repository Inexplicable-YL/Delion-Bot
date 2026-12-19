import { sourceLines, type TextLine } from '../text-navigation';

export type Language =
  'javascript' | 'python' | 'go' | 'rust' | 'shell' | 'jvm' | 'native' | 'ruby' | 'unknown';

export function sourceLanguage(path: string): Language {
  const extension = path.split('.').at(-1)?.toLowerCase();
  switch (extension) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mts':
    case 'cts':
    case 'mjs':
    case 'cjs':
    case 'vue':
    case 'svelte':
      return 'javascript';
    case 'py':
    case 'pyi':
    case 'pyw':
      return 'python';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
      return 'shell';
    case 'kt':
    case 'kts':
    case 'java':
    case 'scala':
      return 'jvm';
    case 'c':
    case 'h':
    case 'cc':
    case 'cpp':
    case 'hpp':
    case 'cs':
    case 'swift':
      return 'native';
    case 'rb':
      return 'ruby';
    default:
      return 'unknown';
  }
}

interface LexicalState {
  closing?: string;
  comment?: boolean;
}

export interface CodeLine extends TextLine {
  code: string;
  depth: number;
  indent: number;
  after: number;
}

function hashComments(language: Language) {
  return language === 'python' || language === 'shell' || language === 'ruby';
}

function unquoted(body: string, language: Language, state: LexicalState) {
  let result = '';
  let start = 0;
  const hash = hashComments(language);
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (state.closing) {
      if (!state.comment && c === '\\' && !(language === 'go' && state.closing === '\x60')) {
        i++;
        continue;
      }
      if (body.startsWith(state.closing, i)) {
        i += state.closing.length - 1;
        state.closing = undefined;
        state.comment = false;
        start = i + 1;
        result += ' ';
      }
      continue;
    }
    if ((hash && c === '#') || (!hash && c === '/' && body[i + 1] === '/'))
      return result + body.slice(start, i);
    if (c === '/' && body[i + 1] === '*' && !hash) {
      result += body.slice(start, i);
      state.comment = true;
      state.closing = '*/';
      i++;
      continue;
    }
    if (c !== '"' && c !== "'" && c !== '\x60') continue;
    if (language === 'rust' && c === "'" && body[i + 2] !== "'") continue;
    result += body.slice(start, i);
    if ((language === 'python' || language === 'jvm') && body.startsWith(c.repeat(3), i)) {
      state.closing = c.repeat(3);
      i += 2;
    } else state.closing = c;
  }
  if (!state.closing) return result + body.slice(start);
  if (
    state.closing.length === 1 &&
    state.closing !== '\x60' &&
    !body.endsWith('\\') &&
    language !== 'shell'
  )
    state.closing = undefined;
  return result;
}

export function* codeLines(text: string, language: Language): Generator<CodeLine> {
  const state: LexicalState = {};
  let depth = 0;
  for (const row of sourceLines(text)) {
    const body = unquoted(row.body, language, state);
    const code = body.trim();
    const indent = body.length - body.trimStart().length;
    const before = depth;
    for (const char of code) {
      if (char === '{') depth++;
      if (char === '}') depth = Math.max(0, depth - 1);
    }
    yield { ...row, code, depth: before, indent, after: depth };
  }
}
