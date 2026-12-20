import { t as i18nT } from '../../../core/protocol/i18n';
import { Button } from '../../../ui/Button';
import { useUpdateState, deferInstall, runUpdateAction } from './update';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../../ui/Dialog';

export function UpdatePrompt() {
  const state = useUpdateState((snapshot) => snapshot.snapshot);
  const preparing = useUpdateState((snapshot) => snapshot.preparingInstall);
  const dismissedVersion = useUpdateState((snapshot) => snapshot.dismissedVersion);
  const installing = state?.phase === 'installing';
  const busy = preparing || installing;
  const version = state?.version ?? state?.currentVersion;
  const ready = state?.phase === 'ready';
  if (!busy && (!state || !ready || dismissedVersion === version)) return null;

  const dismiss = () => useUpdateState.setState({ dismissedVersion: version ?? null });
  const choose = async (action: () => Promise<boolean>) => {
    if (await action()) dismiss();
  };

  return (
    <Dialog onOpenChange={(open) => !busy && !open && dismiss()} open>
      <DialogContent
        size="sm"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogTitle>
          {busy
            ? installing
              ? i18nT('update.opening_the_installation_wizard')
              : i18nT('update.saving_workspace')
            : state?.version
              ? i18nT('update.new_version_2', { value0: state.version })
              : i18nT('update.new_version')}
        </DialogTitle>
        {!busy && <DialogDescription>{i18nT('update.it_will_be_installed')}</DialogDescription>}
        {!busy && (
          <DialogFooter>
            <Button autoFocus onClick={() => void choose(deferInstall)} variant="secondary">
              {i18nT('update.reminder_next_time_you')}
            </Button>
            <Button onClick={() => void choose(() => runUpdateAction('install'))}>
              {i18nT('update.exit_and_install')}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
