import { t as i18nT } from '../../../core/protocol/i18n';
import { Button } from '../../../ui/Button';
import { DownloadProgressRow } from '../../../ui/DownloadProgress';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { useUpdateState, runUpdateAction, updateView } from './update';

export function UpdateControl() {
  const state = useUpdateState((snapshot) => snapshot.snapshot);

  if (!state) return null;
  const view = updateView(state);
  const action = view.action;

  return (
    <SettingsGroup settingId="app-update" title={i18nT('settings.about')}>
      <SettingRow
        description={
          <span className="grid gap-0.5">
            <span>
              {i18nT('update.current_version')} {state.currentVersion}
            </span>
            {view.status ? <span role="status">{view.status}</span> : null}
          </span>
        }
        settingId="check-update"
        title={i18nT('update.application_version')}
      >
        {view.progress !== null ? (
          <DownloadProgressRow
            barClassName="w-16 md:w-40"
            label={i18nT('update.update_download_progress')}
            received={state.transferred}
            total={state.total}
          />
        ) : null}
        {action && view.label ? (
          <Button
            onClick={() => {
              if (action === 'install' && state.phase === 'ready')
                useUpdateState.setState({ dismissedVersion: null });
              else void runUpdateAction(action);
            }}
            size="sm"
            variant={action === 'download' || action === 'install' ? 'default' : 'secondary'}
          >
            {view.label}
          </Button>
        ) : null}
      </SettingRow>
    </SettingsGroup>
  );
}
