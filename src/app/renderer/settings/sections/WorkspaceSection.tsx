import { useState } from 'react';
import { FolderIcon as Folder } from '@heroicons/react/24/outline';
import type { WorkbenchLayout } from '../../../../core/protocol/workbench';
import { Button } from '../../../../ui/Button';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { showToast } from '../../../../ui/Toast';
import { workspaceClient, useWorkspaceStore } from '../../../../modules/workspace/view';
import { errorMessage } from '../../../../core/protocol/contract';
import { t } from '../../../../core/protocol/i18n';

const defaultLayout: WorkbenchLayout = {
  root: { type: 'group', id: 'primary', tabs: [], active: null },
  focus: 'primary',
  maximized: null,
};

function currentProjectId(): string | null {
  const raw =
    typeof localStorage === 'undefined' ? null : localStorage.getItem('nisyro.workspace.project');
  return raw ? raw : null;
}

export function WorkspaceSection() {
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const [busy, setBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);

  const chooseDirectory = () => {
    if (!window.nisyro) return;
    void workspaceClient
      .chooseDirectory()
      .then(() => useWorkspaceStore.getState().refresh())
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_choose_folder'),
          description: errorMessage(cause),
        }),
      );
  };

  const projectId = currentProjectId();

  const resetLayout = async () => {
    if (!window.nisyro || busy || !projectId) return;
    setBusy(true);
    try {
      await workspaceClient.saveLayout({
        owner: { kind: 'project', id: projectId },
        layout: defaultLayout,
      });
      setResetConfirm(false);
      showToast({
        variant: 'success',
        title: t('shell.layout_reset'),
        description: t('shell.takes_effect_the_next'),
      });
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('shell.reset_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <SectionHeader title={t('shell.workspace')} />
      <SettingsGroup>
        <SettingRow inline settingId="work-directory" title={t('shell.working_directory')}>
          <div className="flex w-full min-w-0 items-center justify-end gap-3">
            <span className="truncate text-ui-subhead text-ink-2" title={directory || undefined}>
              {directory || t('shell.not_selected')}
            </span>
            <Button onClick={chooseDirectory} size="sm" variant="secondary">
              <Folder />
              {t('shell.select')}
            </Button>
          </div>
        </SettingRow>
        <SettingRow settingId="reset-layout" title={t('shell.reset_layout')}>
          <div className="grid content-start justify-items-end gap-1.5">
            {resetConfirm ? (
              <div className="flex items-center gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void resetLayout()}
                  size="sm"
                  variant="destructive"
                >
                  {t('shell.reset')}
                </Button>
                <Button onClick={() => setResetConfirm(false)} size="sm" variant="ghost">
                  {t('shell.cancel')}
                </Button>
              </div>
            ) : (
              <Button
                disabled={busy || !window.nisyro || !projectId}
                onClick={() => {
                  setResetConfirm(true);
                }}
                size="sm"
                variant="secondary"
              >
                {t('shell.reset_current_project_layout')}
              </Button>
            )}
          </div>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
