import { useQuery, type QueryClient } from '@tanstack/react-query';
import { createClient } from '../../../core/protocol/contract';
import { onAgentEvent } from '../../chat/view';
import { onWorkspaceEvent } from '../../workspace/view';
import { libraryContract } from '../contract';

const CHANGE_DEBOUNCE_MS = 300;
const libraryItemsKey = ['library', 'items'];

export const libraryClient = createClient(libraryContract, window.delionBot?.bridge);

export function useLibraryItems() {
  return useQuery({
    queryKey: libraryItemsKey,
    queryFn: () => libraryClient.items(),
    enabled: Boolean(window.delionBot),
    networkMode: 'always',
  });
}

export function refreshLibrary(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: libraryItemsKey });
}

export function connectLibraryQueries(queryClient: QueryClient) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const refreshSoon = () => {
    clearTimeout(pending);
    pending = setTimeout(() => void refreshLibrary(queryClient), CHANGE_DEBOUNCE_MS);
  };
  onWorkspaceEvent('changed', (paths) => {
    if (paths.some((path) => /[\\/]chat-(?:share|sessions)(?:[\\/]|$)/.test(path))) refreshSoon();
  });
  onAgentEvent('session-update', ({ chat }) => {
    if (!chat.running && chat.projectId === null) refreshSoon();
  });
}
