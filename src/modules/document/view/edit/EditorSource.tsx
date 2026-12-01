import { createContext, useContext, type ReactNode } from 'react';
import type { DocumentContent } from '../../../workspace/contract';

export type DocumentDraft = {
  content: DocumentContent;
  text: string;
  saved: string;
  undoRedo?: true;
  saving: boolean;
  error: string | null;
};

export interface EditorSource {
  resolveImage(entryId: string, src: string): string;
  acquire(entryId: string, force?: boolean): Promise<void>;
  edit(entryId: string, text: string, undoRedo?: true): void;
  save(entryId: string): Promise<boolean>;
  release(entryId: string): Promise<boolean>;
  saveAsNewNote?(entryId: string, text: string): void;
}

const EditorSourceContext = createContext<EditorSource | null>(null);

export function EditorSourceProvider({
  source,
  children,
}: {
  source: EditorSource;
  children: ReactNode;
}) {
  return <EditorSourceContext.Provider value={source}>{children}</EditorSourceContext.Provider>;
}

export function useEditorSource(): EditorSource {
  const source = useContext(EditorSourceContext);
  if (!source) throw new Error('EditorSourceProvider 未挂载');
  return source;
}
