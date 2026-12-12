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

const defaultLayout: WorkbenchLayout = {
  root: { type: 'group', id: 'primary', tabs: [], active: null },
  focus: 'primary',
  maximized: null,
};

function currentProjectId(): string | null {
  const raw =
    typeof localStorage === 'undefined' ? null : localStorage.getItem('delion.workspace.project');
  return raw ? raw : null;
}

export function WorkspaceSection() {
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const [busy, setBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);

  const chooseDirectory = () => {
    if (!window.delionBot) return;
    void workspaceClient
      .chooseDirectory()
      .then(() => useWorkspaceStore.getState().refresh())
      .catch((cause: unknown) =>
        showToast({ variant: 'error', title: '选择目录失败', description: errorMessage(cause) }),
      );
  };

  const projectId = currentProjectId();

  const resetLayout = async () => {
    if (!window.delionBot || busy || !projectId) return;
    setBusy(true);
    try {
      await workspaceClient.saveLayout({
        owner: { kind: 'project', id: projectId },
        layout: defaultLayout,
      });
      setResetConfirm(false);
      showToast({ variant: 'success', title: '布局已重置', description: '下次进入该项目时生效。' });
    } catch (cause) {
      showToast({ variant: 'error', title: '重置失败', description: errorMessage(cause) });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <SectionHeader title="工作区" />
      <SettingsGroup>
        <SettingRow inline settingId="work-directory" title="工作目录">
          <div className="flex w-full min-w-0 items-center justify-end gap-3">
            <span className="truncate text-ui-subhead text-ink-2" title={directory || undefined}>
              {directory || '未选择'}
            </span>
            <Button onClick={chooseDirectory} size="sm" variant="secondary">
              <Folder />
              选择
            </Button>
          </div>
        </SettingRow>
        <SettingRow settingId="reset-layout" title="布局重置">
          <div className="grid content-start justify-items-end gap-1.5">
            {resetConfirm ? (
              <div className="flex items-center gap-2">
                <Button
                  disabled={busy}
                  onClick={() => void resetLayout()}
                  size="sm"
                  variant="destructive"
                >
                  确认重置
                </Button>
                <Button onClick={() => setResetConfirm(false)} size="sm" variant="ghost">
                  取消
                </Button>
              </div>
            ) : (
              <Button
                disabled={busy || !window.delionBot || !projectId}
                onClick={() => {
                  setResetConfirm(true);
                }}
                size="sm"
                variant="secondary"
              >
                重置当前项目布局
              </Button>
            )}
          </div>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
