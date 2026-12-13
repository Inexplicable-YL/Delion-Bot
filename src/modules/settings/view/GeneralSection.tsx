import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConversationSection } from './agent/ConversationSection';
import { SystemNotifications } from './SystemNotifications';
import type { SessionPreferences } from '../../../core/protocol/session-preferences';
import { useEditorSettings } from '../../document/view';
import { useWorkspaceStore, workspaceClient } from '../../workspace/view';
import { Button } from '../../../ui/Button';
import type { DesktopPreferences } from '../contract';
import { Switch } from '../../../ui/Switch';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { showToast } from '../../../ui/Toast';
import { UpdateControl } from '../../update/view';
import { errorMessage } from '../../../core/protocol/contract';

export function GeneralSection({ navEntries }: { navEntries: ReactNode }) {
  const queryClient = useQueryClient();
  const editor = useEditorSettings();
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const desktop = useQuery({
    queryKey: ['settings', 'desktop'],
    queryFn: () => settingsClient.desktop(),
    enabled: Boolean(window.delionBot),
  });
  const session = useQuery({
    queryKey: ['settings', 'sessionPreferences'],
    queryFn: () => settingsClient.sessionPreferences(),
    enabled: Boolean(window.delionBot),
  });
  const fail = (cause: unknown) =>
    showToast({ variant: 'error', title: '操作失败', description: errorMessage(cause) });
  const save = useMutation({
    mutationFn: (next: DesktopPreferences) => settingsClient.setDesktop(next),
    onSuccess: (next) => queryClient.setQueryData(['settings', 'desktop'], next),
    onError: fail,
  });
  const updateSession = useMutation({
    mutationFn: (patch: Partial<SessionPreferences>) => settingsClient.setSessionPreferences(patch),
    onSuccess: (next) => queryClient.setQueryData(['settings', 'sessionPreferences'], next),
    onError: fail,
  });
  const preference = (key: keyof DesktopPreferences, title: string, description: ReactNode) => (
    <SettingRow settingId={key} title={title} description={description}>
      <Switch
        label={title}
        checked={desktop.data?.[key] ?? false}
        disabled={!desktop.data || save.isPending}
        onChange={(next) => desktop.data && save.mutate({ ...desktop.data, [key]: next })}
      />
    </SettingRow>
  );
  const openAtLogin = useQuery({
    queryKey: ['settings', 'openAtLogin'],
    queryFn: () => settingsClient.openAtLogin().catch(() => false),
    enabled: Boolean(window.delionBot),
  }).data;
  const [busy, setBusy] = useState(false);

  const toggleOpenAtLogin = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    const save = async () => {
      queryClient.setQueryData(
        ['settings', 'openAtLogin'],
        window.delionBot ? await settingsClient.setOpenAtLogin(next) : next,
      );
    };
    try {
      await save();
    } catch (cause) {
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <SectionHeader title="通用" />
      <div className="grid gap-2">
        <SettingsGroup title="应用">
          {preference('tray', '显示在菜单栏或系统托盘', '关闭后，点击窗口关闭按钮会最小化应用。')}
          <SettingRow
            settingId="open-at-login"
            title="开机自启动"
            description="登录系统时自动启动应用。"
          >
            <Switch
              checked={openAtLogin ?? false}
              disabled={openAtLogin === undefined || busy}
              label="开机自启动"
              onChange={(next) => void toggleOpenAtLogin(next)}
            />
          </SettingRow>
          {preference(
            'keepAwake',
            '保持唤醒',
            '接通电源且有任务运行或有待执行的定时任务时，阻止电脑自动睡眠。屏幕仍可熄灭。',
          )}
          {preference(
            'notifications',
            '桌面通知',
            <>
              在后台收到任务、审批和待回答提醒。关闭后通知中心仍会收集消息。
              {['win32', 'darwin'].includes(window.delionBot?.platform ?? '') && (
                <Button
                  size="sm"
                  variant="link"
                  onClick={() => void settingsClient.openNotificationSettings().catch(fail)}
                >
                  打开系统通知设置
                </Button>
              )}
            </>,
          )}
          {desktop.data?.notifications && <SystemNotifications />}
          {desktop.data?.notifications && (
            <SettingRow
              nested
              settingId="notify-progress"
              title="子 Agent 和后台任务进度通知"
              description="开启任务完成提醒后，每次后台任务回报并得到回复时也提醒。关闭后仅在全部完成时提醒。"
            >
              <Switch
                label="子 Agent 和后台任务进度通知"
                checked={session.data?.notifyProgress ?? false}
                disabled={!session.data || updateSession.isPending}
                onChange={(next) => updateSession.mutate({ notifyProgress: next })}
              />
            </SettingRow>
          )}
          <SettingRow
            settingId="working-directory"
            title="工作数据目录"
            description={<span className="wrap-anywhere">{directory} · 更改后不迁移已有文件</span>}
          >
            <Button
              size="sm"
              variant="secondary"
              disabled={!window.delionBot}
              onClick={() =>
                void workspaceClient
                  .chooseDirectory()
                  .then(() => useWorkspaceStore.getState().refresh())
                  .catch(fail)
              }
            >
              更改
            </Button>
          </SettingRow>
          {(desktop.error || session.error) && (
            <p role="alert" className="py-2 text-ui-callout text-danger">
              {errorMessage(desktop.error ?? session.error)}
            </p>
          )}
        </SettingsGroup>
      </div>
      <SettingsGroup title="文件" settingId="files">
        <SettingRow
          settingId="new-file-tabs"
          title="在新标签页打开文件"
          description="关闭后复用预览标签页，已固定或正在编辑的文件会保留。"
        >
          <Switch
            label="在新标签页打开文件"
            checked={editor.newTabs}
            onChange={editor.setNewTabs}
          />
        </SettingRow>
        <SettingRow
          settingId="word-wrap"
          title="文件预览自动换行"
          description="长行按预览区宽度折行显示，关闭后可横向滚动。文件内容保持不变。"
        >
          <Switch
            label="文件预览自动换行"
            checked={editor.wordWrap}
            onChange={editor.toggleWordWrap}
          />
        </SettingRow>
      </SettingsGroup>
      {session.data && (
        <ConversationSection
          data={session.data}
          save={updateSession.mutate}
          isPending={updateSession.isPending}
        />
      )}
      {navEntries}
      <UpdateControl />
    </div>
  );
}
