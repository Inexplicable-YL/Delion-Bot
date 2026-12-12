import { skipToken, useQuery } from '@tanstack/react-query';
import type { WorkspaceChat } from '../../../../core/protocol/agent';
import type { ReferenceEntry } from '../ChatSource';
import { poolKey, querySessions, useSessions } from '../session/sessions';
import { sessionReferences } from './reference-tokens';
import type { ChatReference } from './drafts';

const noReferences: ChatReference[] = [];

export function useReferenceOptions(
  files: ReferenceEntry[],
  chat: WorkspaceChat | null,
  referenceFolders?: string[],
): ChatReference[] {
  const projectId = chat?.projectId ?? null;
  const sessions = useSessions((state) => state.lists[poolKey(projectId)]);
  const { data } = useQuery({
    queryKey: ['chat', 'reference-sessions', projectId],
    queryFn: chat && !sessions && window.delionBot ? () => querySessions(projectId, '') : skipToken,
  });
  if (!chat) return noReferences;
  return [
    ...files,
    ...(referenceFolders ?? []).map((path) => ({ key: path, title: path })),
    ...sessionReferences(sessions ?? data ?? [], chat.sessionId, files),
  ];
}
