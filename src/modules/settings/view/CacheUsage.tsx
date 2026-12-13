import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Switch } from '../../../ui/Switch';
import { TrashIcon as Trash2 } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { formatBytes } from '../../../ui/format-bytes';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';

export function CacheUsage() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const size = useQuery({
    queryKey: ['settings', 'storageUsage'],
    queryFn: () => settingsClient.storageUsage(),
    enabled: Boolean(window.delionBot),
    retry: false,
  });
  const client = useQueryClient();
  const autoClean = useQuery({
    queryKey: ['settings', 'autoClean'],
    queryFn: () => settingsClient.autoClean(),
    enabled: Boolean(window.delionBot),
  });
  const onError = (cause: unknown) =>
    showToast({ variant: 'error', title: '操作失败', description: errorMessage(cause) });
  const save = useMutation({
    mutationFn: (enabled: boolean) => settingsClient.setAutoClean(enabled),
    onSuccess: (enabled) => client.setQueryData(['settings', 'autoClean'], enabled),
    onError,
  });
  const backup = useMutation({
    mutationFn: () => settingsClient.exportData(),
    onSuccess: (result) => {
      if (result.status === 'failed')
        showToast({ variant: 'error', title: '备份失败', description: result.reason });
      if (result.status === 'exported')
        showToast({
          variant: 'success',
          title: result.skipped.length ? '备份已完成，部分文件未能导出' : '备份已导出',
          description: result.path,
        });
    },
    onError,
  });
  const usage = size.data;
  const bytes = usage?.cache ?? null;
  const total = usage ? usage.sessions + usage.cache + usage.other : 0;
  const format = (value: number) => formatBytes(value) ?? '0 B';

  const clear = async () => {
    if (!window.delionBot || busy) return;
    setBusy(true);
    const clearAndReport = async () => {
      const result = await settingsClient.clearCache();
      setConfirming(false);
      void size.refetch();
      const freed = formatBytes(result.freed);
      showToast({
        variant: 'success',
        title: freed ? `已清除 ${freed}` : '没有可清除的缓存',
        description: result.blocked ? '部分文件正被占用，重启应用后可再清除。' : undefined,
      });
    };
    try {
      await clearAndReport();
    } catch (cause) {
      showToast({ variant: 'error', title: '清除缓存失败', description: errorMessage(cause) });
    }
    setBusy(false);
  };

  return (
    <>
      <SettingsGroup title="此设备">
        <SettingRow
          settingId="storage-usage"
          title={
            usage
              ? 'Delion Bot 占用 ' + format(total)
              : size.isError
                ? '无法统计存储空间'
                : '正在统计…'
          }
          description="仅统计应用数据目录，不含外部项目和工作目录。"
        >
          <div className="flex items-center gap-2">
            {usage && (
              <span className="text-ui-subhead text-ink-2">
                计算于{' '}
                {new Date(size.dataUpdatedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={size.isFetching}
              onClick={() => void size.refetch()}
            >
              {size.isFetching ? '统计中…' : '重新统计'}
            </Button>
          </div>
        </SettingRow>
        {usage && (
          <div className="py-3">
            <div className="flex h-3 overflow-hidden rounded-full bg-fill" aria-hidden="true">
              <span className="bg-accent" style={{ flexGrow: usage.sessions }} />
              <span className="bg-warning" style={{ flexGrow: usage.cache }} />
              <span className="bg-ink-3" style={{ flexGrow: usage.other }} />
            </div>
          </div>
        )}
        {size.error && (
          <p className="py-2 text-ui-callout text-danger">{errorMessage(size.error)}</p>
        )}
      </SettingsGroup>
      <SettingsGroup title="存储详情" settingId="cache-usage">
        {usage && (
          <SettingRow
            settingId="session-storage"
            title="对话记录"
            description={usage.count + ' 个主会话，含归档会话'}
            leading={<span className="size-2 shrink-0 rounded-full bg-accent" />}
          >
            {format(usage.sessions)}
          </SettingRow>
        )}
        <SettingRow
          leading={<span className="size-2 shrink-0 rounded-full bg-warning" />}
          description="包括网络缓存、代码缓存和日志。"
          settingId="cache-usage"
          title={
            <span className="flex items-baseline gap-2">
              缓存占用{' '}
              <span className="text-ui-subhead tabular-nums text-ink-2">
                {bytes === null ? '—' : format(bytes)}
              </span>
            </span>
          }
        >
          {confirming ? (
            <div className="flex items-center gap-2">
              <Button disabled={busy} onClick={() => void clear()} size="sm" variant="destructive">
                {busy ? '清除中…' : '确认清除'}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirming(false)}
                size="sm"
                variant="ghost"
              >
                取消
              </Button>
            </div>
          ) : (
            <Button
              disabled={busy || !bytes || !window.delionBot}
              onClick={() => setConfirming(true)}
              size="sm"
              variant="secondary"
            >
              <Trash2 />
              清除缓存
            </Button>
          )}
        </SettingRow>
        <SettingRow
          nested
          settingId="auto-clean"
          title="启动时清理网络缓存"
          description="只清理主窗口的网络缓存，保留会话、登录状态和本地文件。"
        >
          <Switch
            label="启动时清理网络缓存"
            checked={autoClean.data ?? false}
            disabled={autoClean.data === undefined || save.isPending}
            onChange={(next) => save.mutate(next)}
          />
        </SettingRow>
        {usage && (
          <SettingRow
            settingId="other-storage"
            title="其他应用数据"
            description="数据库、设置、附件和扩展等。"
            leading={<span className="size-2 shrink-0 rounded-full bg-ink-3" />}
          >
            {format(usage.other)}
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="数据与备份">
        {usage && (
          <SettingRow
            settingId="data-directory"
            title="应用数据目录"
            description={<span className="wrap-anywhere">{usage.directory}</span>}
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void settingsClient.openDataDirectory().catch(onError)}
            >
              打开目录
            </Button>
          </SettingRow>
        )}
        <SettingRow
          settingId="backup"
          title="本地备份"
          description="导出应用数据、工作目录和技能，可能含有私人信息和凭据，请妥善保管。"
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={backup.isPending}
            onClick={() => backup.mutate()}
          >
            {backup.isPending ? '导出中…' : '导出备份'}
          </Button>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
