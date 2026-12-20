import { Suspense, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Workbench } from '../../module';
import {
  ChatTabSourceProvider,
  onAgentEvent,
  type ChatTabSource,
} from '../../../modules/chat/view';
import { SiteCard, useSiteLinks } from '../../../modules/deploy/view';
import {
  DocumentHostProvider,
  DocumentTab,
  documentTabId,
  findKeyOf,
  parseDocumentTabId,
  useFindStore,
} from '../../../modules/document/view';
import { LibraryPickerDialog, type LibraryFileProps } from '../../../modules/library/view';
import { ReviewHostProvider } from '../../../modules/review/view';
import { matchShortcut } from '../../../modules/settings/contract';
import {
  chatStorageSessionId,
  onWorkspaceEvent,
  useWorkspaceStore,
} from '../../../modules/workspace/view';
import { useNavigationStore } from '../navigation/view';
import { ErrorBoundary } from '../shell/ErrorBoundary';
import { useShortcuts } from '../shell/shortcuts';
import { opensInApp } from '../../views';
import { closeTabEverywhere } from './layout-store';
import { documentHost, referenceSource } from './WorkbenchShell';
import { t } from '../../../core/protocol/i18n';

const groupId = 'library';

export function LibraryDocument({ path, sessionId, onOpen, onClose, title }: LibraryFileProps) {
  const queryClient = useQueryClient();
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const bindings = useShortcuts((state) => state.bindings);
  const tabId = documentTabId(path);
  const openFile = (key: string) =>
    onOpen(key, (directory && chatStorageSessionId(directory, key)) || sessionId);
  const workbench: Workbench = {
    open: (tab) => {
      const document = parseDocumentTabId(tab);
      if (document) openFile(document.entryId);
      else useNavigationStore.getState().openChat(sessionId, null);
    },
    openDocument: openFile,
    close: closeTabEverywhere,
  };
  const chatSource: ChatTabSource = {
    document: { key: path, title: path.split(/[\\/]/).pop() ?? path, sessionId },
    referenceSource,
    LibraryPicker: LibraryPickerDialog,
    SiteCard,
    siteLinks: useSiteLinks(),
    navigate: (target) => useNavigationStore.getState().navigate(target),
    onCreateProject: () => useNavigationStore.getState().newProject(),
    workbench,
    opensLink: opensInApp,
    openReplyFile: (key, replySessionId) => onOpen(key, replySessionId),
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[role="dialog"]')) return;
    const mac = window.nisyro?.platform === 'darwin';
    const action = matchShortcut(bindings, event.nativeEvent, 'workbench', mac ? 'mac' : 'other');
    if (action === 'find') {
      event.preventDefault();
      useFindStore.getState().show(findKeyOf(groupId, tabId));
    } else if (action === 'close-tab') {
      const editing = target?.closest('input, textarea, .cm-editor, [contenteditable="true"]');
      if (editing && !(mac && event.metaKey)) return;
      event.preventDefault();
      onClose();
    }
  };

  return (
    <ChatTabSourceProvider source={chatSource}>
      <ReviewHostProvider host={workbench}>
        <DocumentHostProvider host={{ ...documentHost, onClose, title }}>
          <div
            ref={(element) => {
              if (!element) return;
              const refreshFile = (paths: string[]) => {
                const comparable = (value: string) =>
                  /^(?:[a-z]:[\\/]|\\\\)/i.test(value)
                    ? value.replaceAll('\\', '/').toLowerCase()
                    : value;
                if (paths.some((changed) => comparable(changed) === comparable(path)))
                  void queryClient.invalidateQueries({ queryKey: ['preview', tabId] });
              };
              const stopFile = onWorkspaceEvent('fileContentsChanged', refreshFile);
              const stopEntries = onWorkspaceEvent('changed', refreshFile);
              const stopSession = onAgentEvent('session-update', ({ chat }) => {
                if (chat.sessionId === sessionId && !chat.running)
                  void queryClient.invalidateQueries({ queryKey: ['preview', tabId] });
              });
              return () => {
                stopFile();
                stopEntries();
                stopSession();
              };
            }}
            aria-label={t('shell.library_file')}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden @container"
            onKeyDown={onKeyDown}
            role="region"
          >
            <ErrorBoundary key={path} title={t('shell.file_error')}>
              <Suspense fallback={<div className="min-h-0 min-w-0 flex-1" />}>
                <DocumentTab groupId={groupId} key={path} tabId={tabId} />
              </Suspense>
            </ErrorBoundary>
          </div>
        </DocumentHostProvider>
      </ReviewHostProvider>
    </ChatTabSourceProvider>
  );
}
