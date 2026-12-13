import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpIcon, ArrowDownIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { SettingRow } from '../../../../ui/SettingRow';
import { Switch } from '../../../../ui/Switch';
import { showToast } from '../../../../ui/Toast';
import { statusLineLabels, statusLineItems, type StatusLineItem } from '../../contract';
import { settingsClient } from '../client';

export function StatusLineSection() {
  const client = useQueryClient();
  const queryKey = ['settings', 'statusLine'];
  const { data, error } = useQuery({ queryKey, queryFn: () => settingsClient.statusLine() });
  const { mutate: save, isPending } = useMutation({
    mutationFn: (items: StatusLineItem[]) => settingsClient.setStatusLine(items),
    onSuccess: (items) => client.setQueryData(queryKey, items),
    onError: (cause) =>
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) }),
  });
  if (!data) return <p role="status">{error ? errorMessage(error) : '正在读取设置…'}</p>;
  const items = [...data, ...statusLineItems.filter((id) => !data.includes(id))];
  return (
    <div className="grid gap-10">
      <SectionHeader
        title="对话状态栏"
        description="按列表顺序显示在主对话输入框下方。没有数据的项目会自动隐藏。"
      />
      <SettingsGroup
        title="显示项目"
        action={
          <Button
            size="sm"
            variant="secondary"
            disabled={!data.length || isPending}
            onClick={() => save([])}
          >
            全部隐藏
          </Button>
        }
      >
        {items.map((id, index) => {
          const label = statusLineLabels[id];
          const enabled = index < data.length;
          const move = (to: number) => {
            const next = data.slice();
            next.splice(index, 1);
            next.splice(to, 0, id);
            save(next);
          };
          return (
            <SettingRow settingId={id} key={id} title={label}>
              <div className="flex items-center gap-2">
                {enabled && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={'上移' + label}
                      disabled={isPending || index === 0}
                      onClick={() => move(index - 1)}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={'下移' + label}
                      disabled={isPending || index === data.length - 1}
                      onClick={() => move(index + 1)}
                    >
                      <ArrowDownIcon />
                    </Button>
                  </>
                )}
                <Switch
                  label={label}
                  checked={enabled}
                  disabled={isPending}
                  onChange={(next) =>
                    save(next ? [...data, id] : data.filter((item) => item !== id))
                  }
                />
              </div>
            </SettingRow>
          );
        })}
      </SettingsGroup>
    </div>
  );
}
