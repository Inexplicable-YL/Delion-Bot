import { useQuery } from '@tanstack/react-query';
import { sitesQuery } from '../../../modules/deploy/view';

export function useSessionSites(sessionId: string | null, enabled = true) {
  return (
    useQuery({
      ...sitesQuery,
      enabled: enabled && sessionId !== null,
      select: (sites) => sites.filter((site) => site.sessionId === sessionId),
    }).data ?? []
  );
}
