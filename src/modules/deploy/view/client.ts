import { useQuery } from '@tanstack/react-query';
import { createClient } from '../../../core/protocol/contract';
import { deployContract, type DeployedSite } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.nisyro?.bridge;

export const deployClient = createClient(deployContract, bridge);

export const sitesKey = ['deploy', 'sites', 'list'] as const;
export const credentialsKey = ['deploy', 'credentials', 'status'] as const;

export const sitesQuery = {
  queryKey: sitesKey,
  queryFn: () => deployClient.sites(),
};

export function useSites() {
  return useQuery(sitesQuery);
}

export function useCredentialStatus() {
  return useQuery({
    queryKey: credentialsKey,
    queryFn: () => deployClient.credentials(),
  });
}

export const domainStatusKey = (siteId: string) => ['deploy', 'domain-status', siteId] as const;

export function useDomainStatus(site: DeployedSite, { always = false } = {}) {
  const credentials = useCredentialStatus();
  const waiting = site.pendingDomains.length > 0;
  return useQuery({
    queryKey: domainStatusKey(site.id),
    queryFn: () => deployClient.domainStatus(site.id),
    enabled:
      !site.unpublishedAt &&
      credentials.data?.configured[site.provider] === true &&
      (always || waiting),
    retry: false,
    staleTime: 30_000,
    refetchInterval: (query) =>
      waiting ||
      query.state.data?.some(
        (binding) => binding.state === 'pending' || binding.state === 'certificate',
      )
        ? 15_000
        : false,
  });
}
