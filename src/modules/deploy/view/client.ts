import { useQuery } from '@tanstack/react-query';
import { createClient } from '../../../core/protocol/contract';
import { deployContract } from '../contract';

const bridge = typeof window === 'undefined' ? undefined : window.delionBot?.bridge;

export const deployClient = createClient(deployContract, bridge);

export const sitesKey = ['deploy', 'sites', 'list'] as const;
export const credentialsKey = ['deploy', 'credentials', 'status'] as const;

export function useSites() {
  return useQuery({ queryKey: sitesKey, queryFn: () => deployClient.sites() });
}

export function useCredentialStatus() {
  return useQuery({
    queryKey: credentialsKey,
    queryFn: () => deployClient.credentials(),
  });
}
