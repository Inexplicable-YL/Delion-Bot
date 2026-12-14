import { queryOptions, skipToken } from '@tanstack/react-query';
import { reviewClient } from './client';

export function projectChangesQuery(projectId: string) {
  return queryOptions({
    queryKey: ['review', 'uncommitted', projectId],
    queryFn: () => reviewClient.readUncommittedChanges(projectId),
    enabled: Boolean(window.delionBot),
    staleTime: 10_000,
    refetchInterval: 10_000,
  });
}

export function fileTimelineQuery(path: string | null, enabled = true) {
  return queryOptions({
    queryKey: ['review', 'fileTimeline', path],
    queryFn: path === null ? skipToken : () => reviewClient.fileTimeline({ path }),
    enabled: enabled && path !== null && Boolean(window.delionBot),
    refetchInterval: 10_000,
  });
}

export function fileTimelineFilesQuery() {
  return queryOptions({
    queryKey: ['review', 'fileTimeline', 'files'],
    queryFn: () => reviewClient.fileTimelineFiles(),
    enabled: Boolean(window.delionBot),
  });
}

export const PROJECT_TIMELINE_PAGE_SIZE = 50;

export function projectGraphQuery(
  projectId: string,
  allBranches: boolean,
  limit: number,
  open: boolean,
) {
  return queryOptions({
    queryKey: ['review', 'projectGraph', projectId, allBranches, limit],
    queryFn: () => reviewClient.projectGraph({ projectId, allBranches, limit }),
    enabled: open && Boolean(window.delionBot),
    refetchInterval: 10_000,
    placeholderData: (previous, query) =>
      query?.queryKey[2] === projectId && query.queryKey[3] === allBranches ? previous : undefined,
  });
}

export function projectTimelineQuery(
  projectId: string,
  path: string | null,
  limit: number,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ['review', 'projectTimeline', projectId, path, limit],
    queryFn: () => reviewClient.projectTimeline({ projectId, path, limit }),
    enabled: enabled && Boolean(window.delionBot),
    refetchInterval: 10_000,
    placeholderData: (previous, query) =>
      query?.queryKey[2] === projectId && query.queryKey[3] === path ? previous : undefined,
  });
}

export function projectCommitQuery(projectId: string, hash: string, enabled = true, base?: string) {
  return queryOptions({
    queryKey: ['review', 'project-review', { kind: 'commit', projectId, hash, base }],
    queryFn: () => reviewClient.readProjectCommit({ projectId, hash, base }),
    enabled: enabled && Boolean(window.delionBot),
    staleTime: Infinity,
  });
}

export function projectCommitUrlQuery(projectId: string, hash: string, enabled: boolean) {
  return queryOptions({
    queryKey: ['review', 'projectCommitUrl', projectId, hash],
    queryFn: () => reviewClient.projectCommitUrl({ projectId, hash }),
    enabled: enabled && Boolean(window.delionBot),
    staleTime: Infinity,
  });
}
