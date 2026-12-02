import { createContext, useContext, type ReactNode } from 'react';
import type { ChatComment } from '../../../../core/protocol/agent';
import type { Navigate } from '../../../../app/module';
import type { DocumentContent, ResourceRef } from '../../../workspace/contract';
import type { TabId } from '../../../../core/protocol/workbench';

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
