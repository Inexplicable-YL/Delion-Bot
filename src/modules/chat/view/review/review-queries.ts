import { queryOptions, skipToken } from '@tanstack/react-query';
import { chatClient } from '../client';

export function projectChangesQuery(projectId: string) {
  return queryOptions({
    queryKey: ['chat', 'uncommitted', projectId],
    queryFn: () => chatClient.readUncommittedChanges(projectId),
    enabled: Boolean(window.delionBot),
    staleTime: 10_000,
  });
}

export function fileTimelineQuery(path: string | null, enabled = true) {
  return queryOptions({
    queryKey: ['chat', 'fileTimeline', path],
    queryFn: path === null ? skipToken : () => chatClient.fileTimeline({ path }),
    enabled: enabled && path !== null && Boolean(window.delionBot),
    refetchInterval: 10_000,
  });
}

export function fileTimelineFilesQuery() {
  return queryOptions({
    queryKey: ['chat', 'fileTimeline', 'files'],
    queryFn: () => chatClient.fileTimelineFiles(),
    enabled: Boolean(window.delionBot),
  });
}
