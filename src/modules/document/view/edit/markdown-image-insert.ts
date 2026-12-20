import { t as i18nT } from '../../../../core/protocol/i18n';
import { EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { errorMessage } from '../../../../core/protocol/contract';
import { showToast } from '../../../../ui/Toast';
import { documentClient } from '../client';

export async function saveMarkdownImage(entryId: string, file: File) {
  if (!window.nisyro) throw new Error(i18nT('document.only_desktop_applications_support'));
  return documentClient.saveNoteImage({
    id: entryId,
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
}

export const markdownImageError = (cause: unknown) =>
  showToast({
    variant: 'error',
    title: i18nT('document.failed_to_insert_picture'),
    description: errorMessage(cause),
  });

export function markdownImageReference(name: string, ref: string) {
  const target = encodeURI(ref).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `![${name.replace(/[[\]\n]/g, ' ')}](${target})`;
}

export function markdownImageInsert(
  save: (file: File) => Promise<string>,
  onError: (error: unknown) => void,
): Extension {
  const insert = (view: EditorView, files: File[], at: number) => {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (!images.length) return false;
    void (async () => {
      let pos = at;
      for (const file of images) {
        try {
          const ref = await save(file);
          const text = markdownImageReference(file.name, ref);
          view.dispatch({
            changes: { from: pos, insert: text },
            selection: { anchor: pos + text.length },
          });
          pos += text.length;
        } catch (error) {
          onError(error);
        }
      }
    })();
    return true;
  };
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      if (!insert(view, [...(event.clipboardData?.files ?? [])], view.state.selection.main.head))
        return false;
      event.preventDefault();
      return true;
    },
    drop: (event, view) => {
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (
        !insert(view, [...(event.dataTransfer?.files ?? [])], at ?? view.state.selection.main.head)
      )
        return false;
      event.preventDefault();
      return true;
    },
  });
}
