import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import { t } from '../../../../core/protocol/i18n';
import type { SessionPreferences } from '../../../../core/protocol/session-preferences';
import { showToast } from '../../../../ui/Toast';
import { settingsClient } from '../client';

export function useSessionPreferences() {
  const queryClient = useQueryClient();
  const session = useQuery({
    queryKey: ['settings', 'sessionPreferences'],
    queryFn: () => settingsClient.sessionPreferences(),
    enabled: Boolean(window.nisyro),
  });
  const update = useMutation({
    mutationFn: (patch: Partial<SessionPreferences>) => settingsClient.setSessionPreferences(patch),
    onSuccess: (next) => queryClient.setQueryData(['settings', 'sessionPreferences'], next),
    onError: (cause: unknown) =>
      showToast({
        variant: 'error',
        title: t('settings.operation_failed'),
        description: errorMessage(cause),
      }),
  });
  return {
    data: session.data,
    error: session.error,
    save: update.mutate,
    isPending: update.isPending,
  };
}
