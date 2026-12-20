import { t as i18nT } from '../../../core/protocol/i18n';
import { create } from 'zustand';
import { errorMessage } from '../../../core/protocol/contract';
import { showToast } from '../../../ui/Toast';
import type { UpdateReason, UpdateSnapshot, UpdateStep } from '../contract';
import { onUpdateEvent, updateClient } from './client';

export type UpdateAction = UpdateStep;

export interface UpdateView {
  status: string | null;
  action: UpdateAction | null;
  label: string | null;
  progress: number | null;
}

const REASON_STATUS: Record<UpdateReason, string> = {
  'not-packaged': 'update.development_runs_do_not',
  'platform-unsupported': 'update.the_current_platform_does',
  'feed-not-configured': 'update.automatic_updates_are_not',
  'feed-unavailable': 'update.unable_to_obtain_update',
  'invalid-update': 'update.update_file_verification_failed',
  cancelled: 'update.canceled',
  failed: 'update.update_failed',
};

function failureAction(
  reason: UpdateReason,
  failedAt: UpdateStep | null,
): { action: UpdateAction | null; label: string | null } {
  if (
    reason === 'not-packaged' ||
    reason === 'platform-unsupported' ||
    reason === 'feed-not-configured'
  )
    return { action: null, label: null };
  return { action: failedAt ?? 'check', label: i18nT('update.retry') };
}

export function updateView(state: UpdateSnapshot): UpdateView {
  switch (state.phase) {
    case 'idle':
      return {
        status: null,
        action: 'check',
        label: i18nT('update.check_for_updates'),
        progress: null,
      };
    case 'checking':
      return {
        status: i18nT('update.checking'),
        action: null,
        label: null,
        progress: null,
      };
    case 'up-to-date':
      return {
        status: i18nT('update.already_the_latest_version'),
        action: 'check',
        label: i18nT('update.check_again'),
        progress: null,
      };
    case 'available':
      return {
        status: state.version
          ? i18nT('update.there_is_a_new_2', { value0: state.version })
          : i18nT('update.there_is_a_new'),
        action: 'download',
        label: i18nT('update.download_updates'),
        progress: null,
      };
    case 'downloading':
      return {
        status:
          state.progress >= 1
            ? i18nT('update.the_download_has_been')
            : i18nT('update.downloading_updates'),
        action: null,
        label: null,
        progress: state.progress,
      };
    case 'ready':
      return {
        status: i18nT('update.the_update_has_been'),
        action: 'install',
        label: i18nT('update.install_updates'),
        progress: null,
      };
    case 'installing':
      return {
        status: i18nT('update.the_installation_wizard_is'),
        action: null,
        label: null,
        progress: null,
      };
    case 'unsupported':
    case 'error': {
      const reason = state.reason ?? 'failed';
      return {
        status:
          state.failedAt === 'install'
            ? i18nT('update.the_installation_wizard_cannot')
            : i18nT(REASON_STATUS[reason]),
        ...failureAction(reason, state.failedAt),
        progress: null,
      };
    }
  }
}

export function pendingUpdate(state: UpdateSnapshot): boolean {
  return state.phase === 'available' || state.phase === 'downloading' || state.phase === 'ready';
}

interface UpdateState {
  snapshot: UpdateSnapshot | null;
  preparingInstall: boolean;
  dismissedVersion: string | null;
  beforeInstall: (() => Promise<void>) | null;
}

export const useUpdateState = create<UpdateState>(() => ({
  snapshot: null,
  preparingInstall: false,
  dismissedVersion: null,
  beforeInstall: null,
}));

export function startUpdateMirror() {
  if (!window.nisyro) return;
  if (window.nisyro.updatedOnLaunch) {
    showToast({
      variant: 'success',
      title: i18nT('update.updated_to_nisyro', { value0: window.nisyro.version }),
    });
  }
  const receive = (snapshot: UpdateSnapshot) => {
    const previous = useUpdateState.getState().snapshot;
    useUpdateState.setState({ snapshot });
    if (
      snapshot.phase === 'error' &&
      snapshot.failedAt === 'install' &&
      (previous?.phase !== 'error' || previous.failedAt !== 'install')
    ) {
      showToast({
        variant: 'error',
        title: i18nT('update.unable_to_start_installation'),
        description:
          updateView(snapshot).status ?? i18nT('update.please_download_the_installation'),
      });
    }
  };
  let receivedPush = false;
  onUpdateEvent('state', (snapshot) => {
    receivedPush = true;
    receive(snapshot);
  });
  void updateClient.state().then(
    (snapshot) => {
      if (!receivedPush) receive(snapshot);
    },
    () => {},
  );
}

export async function runUpdateAction(action: UpdateAction): Promise<boolean> {
  if (!window.nisyro) return false;
  if (action === 'install') {
    if (useUpdateState.getState().preparingInstall) return false;
    useUpdateState.setState({ preparingInstall: true });
    try {
      await useUpdateState.getState().beforeInstall?.();
    } catch (error) {
      useUpdateState.setState({ preparingInstall: false });
      showToast({
        variant: 'error',
        title: i18nT('update.temporarily_unable_to_install'),
        description:
          error instanceof Error ? error.message : i18nT('update.failed_to_save_workspace'),
      });
      return false;
    }
  }
  try {
    const result = await updateClient[action]();
    const current = useUpdateState.getState().snapshot;
    if (
      action === 'download' &&
      result.phase === 'ready' &&
      current?.phase === 'downloading' &&
      current.version === result.version
    ) {
      useUpdateState.setState({ snapshot: result });
    }
    if (result.phase === 'error' || result.phase === 'unsupported') {
      return false;
    }
    return true;
  } catch (error) {
    console.error('Update action failed', error);
    showToast({
      variant: 'error',
      title: i18nT('update.update_operation_failed'),
      description: errorMessage(error),
    });
    return false;
  } finally {
    if (action === 'install') useUpdateState.setState({ preparingInstall: false });
  }
}

export async function deferInstall(): Promise<boolean> {
  try {
    if (!window.nisyro) return false;
    await updateClient.deferInstall();
    return true;
  } catch (error) {
    console.error('Defer update install failed', error);
    showToast({
      variant: 'error',
      title: i18nT('update.failed_to_set_reminder'),
      description: errorMessage(error),
    });
    return false;
  }
}
