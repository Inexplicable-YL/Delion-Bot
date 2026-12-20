import { t as i18nT } from '../../../../core/protocol/i18n';
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { ChatComment, ChatMediaView } from '../../../../core/protocol/agent';
import type { Navigate } from '../../../../app/module';
import type { DocumentContent, ResourceRef } from '../../../workspace/contract';
import { isChatUploadPath, parseRemoteNodeId } from '../../../workspace/contract';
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

export type QuoteDocumentSelection = (comment: ChatComment, image?: ChatMediaView) => void;

export interface DocumentHost {
  resolveImage(entryId: string, src: string): string;
  acquire(entryId: string, force?: boolean, initialContent?: DocumentContent): Promise<void>;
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
  onClose?(): void;
  title?: ReactNode;
  Chat?: ComponentType<{
    entryId: string;
    groupId: string;
    children: (onQuote: QuoteDocumentSelection, bottomInset?: number) => ReactNode;
  }>;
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
  if (!host) throw new Error(i18nT('document.documenthostprovider_is_not_mounted'));
  return host;
}

export function useDocumentImageResolver() {
  return useContext(DocumentHostContext)?.resolveImage;
}

export function useDocumentLocked(entryId: string | null) {
  return useWorkspaceStore(
    (state) => entryId !== null && isChatUploadPath(state.workspace.directory, entryId),
  );
}

export function useDocumentChangeRequest(
  entryId: string,
  text: string,
  onQuote?: QuoteDocumentSelection,
) {
  const quoteToChat = useContext(DocumentHostContext)?.quoteToChat;
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const path = useWorkspaceStore(
    (state) => state.workspace.entries.find((entry) => entry.id === entryId)?.path ?? entryId,
  );
  const sessionId =
    directory && !parseRemoteNodeId(path) ? chatStorageSessionId(directory, path) : null;
  const quoteSelection =
    onQuote ??
    (quoteToChat && sessionId
      ? (comment: ChatComment) => quoteToChat(sessionId, comment)
      : undefined);
  if (!quoteSelection) return undefined;
  return ({ start, end }: MarkdownSelection) => {
    const selected = text.slice(start, end);
    const quote = selected.trim();
    if (!quote) return;
    const from = start + selected.length - selected.trimStart().length;
    const lineOf = (offset: number) => text.slice(0, offset).split(/\r\n|[\r\n]/).length;
    quoteSelection({
      quote: quote.slice(0, 20_000).trimEnd(),
      comment: '',
      file: {
        path: parseRemoteNodeId(path)?.path ?? path,
        startLine: lineOf(from),
        endLine: lineOf(from + quote.length),
      },
    });
  };
}
