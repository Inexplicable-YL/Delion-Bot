import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { ConfirmDialog } from '../../../ui/Dialog';
import { showToast } from '../../../ui/Toast';
import { useNavigationStore } from './view';
import { t } from '../../../core/protocol/i18n';

export function RestoreDialog() {
  const request = useNavigationStore((state) => state.restoreRequest);
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: async (pending: NonNullable<typeof request>) => {
      const open = await pending.restore();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['chat', 'archived'] }),
        queryClient.invalidateQueries({ queryKey: ['chat', 'session-search'] }),
        queryClient.invalidateQueries({ queryKey: ['search'] }),
      ]);
      return open;
    },
    onSuccess: (open) => {
      useNavigationStore.setState({ restoreRequest: null });
      open();
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: t('shell.restore_failed'),
        description: errorMessage(cause),
      }),
  });

  return (
    <ConfirmDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !restore.isPending) useNavigationStore.setState({ restoreRequest: null });
      }}
      title={
        <span className="wrap-anywhere">
          {t('shell.restore_2', { title: request?.title ?? '' })}
        </span>
      }
      description={t('shell.restore_the_archived_chat')}
      confirmLabel={restore.isPending ? t('shell.restoring') : t('shell.restore_and_open')}
      busy={restore.isPending}
      onConfirm={() => {
        if (request) restore.mutate(request);
      }}
    />
  );
}
