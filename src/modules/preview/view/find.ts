import { create } from 'zustand';

export type FindRange = { from: number; to: number };
export type FindChange = FindRange & { insert: string };
export type FindTarget = {
  selection: () => FindRange;
  replace?: (changes: FindChange[]) => void;
  focus?: () => void;
};
export type FindSearch = {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
};
export type FindSession = {
  focus: number;
  position: number | null;
  reveal: number;
  scope: FindRange | null;
};
export type ResolvedFind = {
  matches: FindRange[];
  invalid: boolean;
  current: number;
  reveal: number;
};

const wordCharacter = /[\p{L}\p{N}_]/u;
const isWord = (character: string | undefined) => !!character && wordCharacter.test(character);

function patternOf(search: FindSearch, sticky = false): RegExp | null {
  const source = search.regexp ? search.query : search.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(source, `gm${search.caseSensitive ? '' : 'i'}${sticky ? 'y' : ''}`);
  } catch {
    return null;
  }
}

export function findMatches(
  text: string,
  search: FindSearch,
  scope: FindRange | null,
): FindRange[] | null {
  if (!search.query) return [];
  const pattern = patternOf(search);
  if (!pattern) return null;
  const end = Math.min(scope?.to ?? text.length, text.length);
  const matches: FindRange[] = [];
  pattern.lastIndex = scope?.from ?? 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const from = match.index;
    const to = from + match[0].length;
    if (to > end) break;
    if (from === to) {
      pattern.lastIndex = from + 1;
      continue;
    }
    if (
      search.wholeWord &&
      ((isWord(text[from - 1]) && isWord(text[from])) || (isWord(text[to]) && isWord(text[to - 1])))
    )
      continue;
    matches.push({ from, to });
  }
  return matches;
}

function withCaseOf(source: string, value: string) {
  if (source === source.toUpperCase() && source !== source.toLowerCase())
    return value.toUpperCase();
  if (source === source.toLowerCase() && source !== source.toUpperCase())
    return value.toLowerCase();
  const first = source.charAt(0);
  if (first === first.toUpperCase() && source.slice(1) === source.slice(1).toLowerCase())
    return value.charAt(0).toUpperCase() + value.slice(1);
  return value;
}

export function replacementOf(
  text: string,
  match: FindRange,
  search: FindSearch,
  replacement: string,
  preserveCase: boolean,
): string {
  let value = replacement;
  if (search.regexp) {
    const pattern = patternOf(search, true)!;
    pattern.lastIndex = match.from;
    const groups = pattern.exec(text);
    if (groups)
      value = replacement.replace(
        /\$(\$|&|\d+|<([^>]*)>)|\\([nt\\])/g,
        (token, key: string | undefined, name: string | undefined, escaped: string | undefined) => {
          if (escaped) return escaped === 'n' ? '\n' : escaped === 't' ? '\t' : '\\';
          if (key === '$') return '$';
          if (key === '&') return groups[0];
          if (name !== undefined) return groups.groups?.[name] ?? '';
          return Number(key) < groups.length ? (groups[Number(key)] ?? '') : token;
        },
      );
  }
  return preserveCase ? withCaseOf(text.slice(match.from, match.to), value) : value;
}

export function resolveFind(
  session: FindSession | undefined,
  search: FindSearch,
  text: string,
): ResolvedFind | null {
  if (!session) return null;
  const found = findMatches(text, search, session.scope);
  const matches = found ?? [];
  const after = matches.findIndex((match) => match.from >= (session.position ?? 0));
  return {
    matches,
    invalid: found === null,
    current: session.position === null || !matches.length ? -1 : Math.max(after, 0),
    reveal: session.reveal,
  };
}

export const findKeyOf = (groupId: string, tabId: string) => `${groupId}:${tabId}`;

type FindStore = {
  search: FindSearch;
  replacement: string;
  replaceOpen: boolean;
  preserveCase: boolean;
  sessions: Record<string, FindSession>;
  show: (key: string) => void;
  hide: (key: string) => void;
  toggle: (key: string) => void;
  update: (key: string, patch: Partial<FindSession>) => void;
};

export const useFindStore = create<FindStore>((set, get) => ({
  search: { query: '', caseSensitive: false, wholeWord: false, regexp: false },
  replacement: '',
  replaceOpen: false,
  preserveCase: false,
  sessions: {},
  show: (key) =>
    set(({ sessions }) => {
      const session = sessions[key];
      return {
        sessions: {
          ...sessions,
          [key]: session
            ? { ...session, focus: session.focus + 1 }
            : { focus: 0, position: null, reveal: 0, scope: null },
        },
      };
    }),
  hide: (key) =>
    set(({ sessions }) => ({
      sessions: Object.fromEntries(Object.entries(sessions).filter(([id]) => id !== key)),
    })),
  toggle: (key) => (get().sessions[key] ? get().hide(key) : get().show(key)),
  update: (key, patch) =>
    set(({ sessions }) => {
      const session = sessions[key];
      return session ? { sessions: { ...sessions, [key]: { ...session, ...patch } } } : {};
    }),
}));
