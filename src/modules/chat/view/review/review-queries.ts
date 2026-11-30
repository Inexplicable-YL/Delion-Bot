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

export const PROJECT_TIMELINE_PAGE_SIZE = 50;

export function projectTimelineQuery(
  projectId: string,
  path: string | null,
  limit: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ['chat', 'projectTimeline', projectId, path, limit],
    queryFn: () => chatClient.projectTimeline({ projectId, path, limit }),
    enabled: enabled && Boolean(window.delionBot),
    refetchInterval: 10_000,
    placeholderData: (previous, query) =>
      query?.queryKey[2] === projectId && query.queryKey[3] === path ? previous : undefined,
  });
}

export function projectCommitQuery(projectId: string, hash: string, enabled = true) {
  return queryOptions({
    queryKey: ['chat', 'project-review', { kind: 'commit', projectId, hash }],
    queryFn: () => chatClient.readProjectCommit({ projectId, hash }),
    enabled: enabled && Boolean(window.delionBot),
    staleTime: Infinity,
  });
}

export function projectCommitUrlQuery(projectId: string, hash: string, enabled: boolean) {
  return queryOptions({
    queryKey: ['chat', 'projectCommitUrl', projectId, hash],
    queryFn: () => chatClient.projectCommitUrl({ projectId, hash }),
    enabled: enabled && Boolean(window.delionBot),
    staleTime: Infinity,
  });
}
