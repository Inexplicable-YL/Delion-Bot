import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { searchKeymap } from '@codemirror/search';
import type { FindTarget, ResolvedFind } from './find';

export const editorFindTarget = (view: EditorView): FindTarget => ({
  selection: () => view.state.selection.main,
  replace: (changes) => view.dispatch({ changes, userEvent: 'input.replace' }),
  focus: () => view.focus(),
});

const panelKeys = new Set(['Mod-f', 'F3', 'Mod-g', 'Escape']);
export const editorSearchKeymap = searchKeymap.filter(({ key }) => !panelKeys.has(key!));

const setFind = StateEffect.define<ResolvedFind | null>();
const matchMark = Decoration.mark({ class: 'cm-find-match' });
const currentMark = Decoration.mark({ class: 'cm-find-match cm-find-current' });

const findField = StateField.define<{ find: ResolvedFind | null; decorations: DecorationSet }>({
  create: () => ({ find: null, decorations: Decoration.none }),
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setFind)) {
        const find = effect.value;
        return {
          find,
          decorations: Decoration.set(
            (find?.matches ?? []).map((match, index) =>
              (index === find!.current ? currentMark : matchMark).range(match.from, match.to),
            ),
          ),
        };
      }
    return transaction.docChanged
      ? { ...value, decorations: value.decorations.map(transaction.changes) }
      : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

export const findHighlights = [
  findField,
  EditorView.baseTheme({
    '.cm-find-match': { backgroundColor: 'var(--find-match)' },
    '.cm-find-current': { backgroundColor: 'var(--find-match-current)' },
  }),
];

export function syncFind(
  view: EditorView,
  find: ResolvedFind | null,
  reveal?: (position: number) => void,
) {
  const previous = view.state.field(findField).find;
  if (previous === find) return;
  const match =
    find && find.current >= 0 && find.reveal !== previous?.reveal
      ? find.matches[find.current]
      : undefined;
  if (match) reveal?.(match.from);
  view.dispatch({
    effects: match
      ? [setFind.of(find), EditorView.scrollIntoView(match.from, { y: 'center' })]
      : setFind.of(find),
    ...(match && { selection: { anchor: match.from, head: match.to } }),
  });
}
