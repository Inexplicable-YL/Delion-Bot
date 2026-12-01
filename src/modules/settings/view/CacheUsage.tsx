import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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
    queryKey: ['settings', 'cacheSize'],
    queryFn: () => settingsClient.cacheSize(),
    enabled: Boolean(window.delionBot),
    retry: false,
  });
  const bytes = size.data ?? null;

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
    <SettingsGroup settingId="cache-usage">
      <SettingRow
        settingId="cache-usage"
        title={
          <span className="flex items-baseline gap-2">
            缓存占用{' '}
            <span className="text-ui-subhead tabular-nums text-ink-2">
              {bytes === null ? '正在计算…' : (formatBytes(bytes) ?? '0 B')}
            </span>
          </span>
        }
      >
        {confirming ? (
          <div className="flex items-center gap-2">
            <Button disabled={busy} onClick={() => void clear()} size="sm" variant="destructive">
              {busy ? '清除中…' : '确认清除'}
            </Button>
            <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" variant="ghost">
              取消
            </Button>
          </div>
        ) : (
          <Button
            disabled={busy || bytes === null || !window.delionBot}
            onClick={() => setConfirming(true)}
            size="sm"
            variant="secondary"
          >
            <Trash2 />
            清除缓存
          </Button>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}
