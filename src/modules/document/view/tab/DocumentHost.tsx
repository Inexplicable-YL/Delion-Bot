import { createContext, useContext, type ReactNode } from 'react';
import type { ChatComment } from '../../../../core/protocol/agent';
import type { Navigate } from '../../../../app/module';
import type { DocumentContent, ResourceRef } from '../../../workspace/contract';
import { parseRemoteNodeId } from '../../../workspace/contract';
import { chatStorageSessionId, useWorkspaceStore } from '../../../workspace/view';
import type { TabId } from '../../../../core/protocol/workbench';
import type { MarkdownSelection } from '../render/markdown-source-map';

export type DocumentDraft = {
  content: DocumentContent;
  text: string;
  saved: string;
  undoRedo?: true;
  saving: boolean;
  error: string | null;
};

export interface LoadedDocument {
  content: DocumentContent;
  officeRef?: ResourceRef;
  watchesDisk?: boolean;
}

export interface DocumentHost {
  resolveImage(entryId: string, src: string): string;
  acquire(entryId: string, force?: boolean): Promise<void>;
  edit(entryId: string, text: string, undoRedo?: true): void;
  save(entryId: string): Promise<boolean>;
  release(entryId: string): Promise<boolean>;
  saveAsNewNote?(entryId: string, text: string): void;
  loadDocument(tabKey: TabId): Promise<LoadedDocument>;
  readHtmlAsset?(
    documentId: string,
    path: string,
  ): Promise<{ mime: string; content: string } | null>;
  openLink(url: string): void;
  navigate: Navigate;
  onExported?(tabKey: TabId): void;
  quoteToChat?(sessionId: string, comment: ChatComment): void;
}

const DocumentHostContext = createContext<DocumentHost | null>(null);

export function DocumentHostProvider({
  host,
  children,
}: {
  host: DocumentHost;
  children: ReactNode;
}) {
  return <DocumentHostContext.Provider value={host}>{children}</DocumentHostContext.Provider>;
}

export function useDocumentHost(): DocumentHost {
  const host = useContext(DocumentHostContext);
  if (!host) throw new Error('DocumentHostProvider 未挂载');
  return host;
}

export function useDocumentImageResolver() {
  return useContext(DocumentHostContext)?.resolveImage;
}

export function useMarkdownChangeRequest(path: string, text: string) {
  const quoteToChat = useContext(DocumentHostContext)?.quoteToChat;
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const sessionId = parseRemoteNodeId(path) ? null : chatStorageSessionId(directory, path);
  if (!quoteToChat || !sessionId) return undefined;
  return ({ start, end }: MarkdownSelection) => {
    const selected = text.slice(start, end);
    const quote = selected.trim();
    if (!quote) return;
    const from = start + selected.length - selected.trimStart().length;
    const lineOf = (offset: number) => text.slice(0, offset).split(/\r\n|[\r\n]/).length;
    quoteToChat(sessionId, {
      quote,
      comment: '',
      file: { path, startLine: lineOf(from), endLine: lineOf(from + quote.length) },
    });
  };
}
