import { useRef, useState, type KeyboardEvent } from 'react';
import { replaceDocument } from './MarkdownEditor';
import type { MarkdownPreviewEditor } from '../render/MarkdownPreview';

type PreviewEdit = { start: number; before: string; after: string };
type PreviewHistory = { text: string | null; undo: PreviewEdit[]; redo: PreviewEdit[] };
const emptyHistory: PreviewHistory = { text: null, undo: [], redo: [] };

export function useMarkdownPreviewHistory(
  text: string,
  onChange?: (text: string, undoRedo?: true) => void,
  onSave?: () => void,
) {
  const editor = useRef<MarkdownPreviewEditor | null>(null);
  const [history, setHistory] = useState(emptyHistory);
  const current = history.text === text ? history : emptyHistory;
  const change = (next: string) => {
    if (next === text) return;
    const { from, to, insert } = replaceDocument(text, next);
    setHistory({
      text: next,
      undo: [...current.undo, { start: from, before: text.slice(from, to), after: insert }],
      redo: [],
    });
    onChange?.(next);
  };
  const run = (action: 'undo' | 'redo') => {
    const edit = current[action].at(-1);
    if (!edit || !onChange) return;
    const from = action === 'undo' ? edit.after : edit.before;
    const to = action === 'undo' ? edit.before : edit.after;
    const next = text.slice(0, edit.start) + to + text.slice(edit.start + from.length);
    const position = edit.start + to.length;
    const apply = (value: string) => onChange(value, true);
    if (editor.current) editor.current.commit(next, { start: position, end: position }, apply);
    else apply(next);
    setHistory(
      action === 'undo'
        ? { text: next, undo: current.undo.slice(0, -1), redo: [...current.redo, edit] }
        : { text: next, redo: current.redo.slice(0, -1), undo: [...current.undo, edit] },
    );
  };
  return {
    editor,
    change,
    run,
    canUndo: current.undo.length > 0,
    canRedo: current.redo.length > 0,
    clear: () => setHistory(emptyHistory),
    onKeyDown: (event: KeyboardEvent) => {
      if (!onChange || !(event.metaKey || event.ctrlKey)) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        run(event.shiftKey || key === 'y' ? 'redo' : 'undo');
      } else if (key === 's') {
        event.preventDefault();
        onSave?.();
      }
    },
  };
}
