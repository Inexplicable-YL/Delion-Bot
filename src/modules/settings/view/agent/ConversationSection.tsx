import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionPermissionLabels } from '../../../../core/protocol/agent';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  sessionPreferencesSchema,
  type SessionPreferences,
} from '../../../../core/protocol/session-preferences';
import { Input } from '../../../../ui/Input';
import { SectionHeader } from '../../../../ui/SectionHeader';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { Switch } from '../../../../ui/Switch';
import { showToast } from '../../../../ui/Toast';
import { llmClient, settingsClient } from '../client';

type NumberKey = {
  [K in keyof SessionPreferences]: SessionPreferences[K] extends number ? K : never;
}[keyof SessionPreferences];

function NumberRow({
  name,
  title,
  description,
  value,
  save,
}: {
  name: NumberKey;
  title: string;
  description: string;
  value: number;
  save: (patch: Partial<SessionPreferences>) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const schema = sessionPreferencesSchema.shape[name];
  return (
    <SettingRow settingId={name} title={title} description={description}>
      <Input
        type="number"
        aria-label={title}
        className="w-24 tabular-nums"
        min={schema.minValue!}
        max={schema.maxValue!}
        step={1}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(null);
        }}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          setDraft(null);
          if (!schema.safeParse(next).success) {
            showToast({
              variant: 'error',
              title: `请输入 ${schema.minValue} 到 ${schema.maxValue} 之间的整数`,
            });
          } else if (next !== value) save({ [name]: next });
        }}
      />
    </SettingRow>
  );
}

export function ModelSetting({
  title,
  settingId,
  fallback,
  description,
  value: choice,
  disabled,
  onChange,
}: {
  title: string;
  settingId: string;
  fallback: string;
  description: string;
  value: SessionPreferences['defaultModel'];
  disabled: boolean;
  onChange: (value: SessionPreferences['defaultModel']) => void;
}) {
  const providers = useQuery({ queryKey: ['llm', 'providers'], queryFn: () => llmClient.list() });
  const models = (providers.data ?? [])
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        label: provider.name + ' · ' + model,
        value: { providerId: provider.id, model },
      })),
    );
  const selected = models.findIndex(
    ({ value }) => value.providerId === choice?.providerId && value.model === choice.model,
  );

  return (
    <SettingRow
      settingId={settingId}
      title={title}
      description={
        providers.error
          ? errorMessage(providers.error)
          : choice && selected < 0
            ? choice.model +
              (settingId === 'default-model'
                ? ' 暂不可用，将跟随最近使用的模型。'
                : ' 暂不可用，请重新选择。')
            : description
      }
    >
      <Select
        disabled={disabled || !providers.data}
        value={choice && selected < 0 ? 'missing' : String(selected)}
        onValueChange={(index) => onChange(models[Number(index)]?.value ?? null)}
      >
        <SelectTrigger aria-label={title} className="max-w-52">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="-1">{fallback}</SelectItem>
          {choice && selected < 0 && (
            <SelectItem value="missing" disabled>
              {choice.model}
            </SelectItem>
          )}
          {models.map(({ label, value }, i) => (
            <SelectItem key={value.providerId + value.model} value={String(i)}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

export function ConversationSection() {
  const client = useQueryClient();
  const queryKey = ['settings', 'sessionPreferences'];
  const { data, error } = useQuery({
    queryKey,
    queryFn: () => settingsClient.sessionPreferences(),
  });
  const { mutate: save, isPending } = useMutation({
    mutationFn: (patch: Partial<SessionPreferences>) => settingsClient.setSessionPreferences(patch),
    onSuccess: (next) => client.setQueryData(queryKey, next),
    onError: (cause) =>
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) }),
  });
  if (!data) return <p role="status">{error ? errorMessage(error) : '正在读取设置…'}</p>;
  const number = (name: NumberKey, title: string, description: string) => (
    <NumberRow name={name} title={title} description={description} value={data[name]} save={save} />
  );
  const toggle = (
    name: 'generateTitle' | 'stopCommands' | 'stopSubagents' | 'autoCompact',
    title: string,
    description: string,
  ) => (
    <SettingRow settingId={name} title={title} description={description}>
      <Switch
        label={title}
        checked={data[name]}
        disabled={isPending}
        onChange={(next) => save({ [name]: next })}
      />
    </SettingRow>
  );
  return (
    <div className="grid gap-10">
      <SectionHeader title="对话与运行" />
      <SettingsGroup title="新会话">
        <ModelSetting
          title="默认模型"
          settingId="default-model"
          fallback="跟随最近使用"
          description="已选择模型的会话保留原设置。"
          value={data.defaultModel}
          disabled={isPending}
          onChange={(defaultModel) => save({ defaultModel })}
        />
        <SettingRow
          settingId="default-permission"
          title="默认权限"
          description="完全访问需要在会话中单独确认。"
        >
          <Select
            disabled={isPending}
            value={data.permission}
            onValueChange={(value) =>
              save({ permission: sessionPreferencesSchema.shape.permission.parse(value) })
            }
          >
            <SelectTrigger aria-label="默认权限">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sessionPreferencesSchema.shape.permission.options.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {sessionPermissionLabels[mode]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        {toggle(
          'generateTitle',
          '自动生成标题',
          '使用模型概括首条消息。关闭后直接使用消息开头，节省一次请求。',
        )}
      </SettingsGroup>
      <SettingsGroup title="上下文与重试" description="从下一次发送开始生效。">
        {toggle(
          'autoCompact',
          '自动压缩上下文',
          '接近上下文上限时总结早期消息。关闭后需手动压缩，超出上限时请求可能失败。',
        )}
        {number('keepRecentTokens', '保留近期内容', '压缩时尽量保留的最近消息量，单位为 token。')}
        {number('retries', '自动重试次数', '模型请求遇到临时错误时重试。设为 0 关闭会话层重试。')}
        {data.retries > 0 &&
          number('retryDelay', '首次重试等待时间', '单位为秒，后续重试逐次延长。')}
      </SettingsGroup>
      <SettingsGroup title="目标与后台任务">
        {number(
          'goalRounds',
          '目标轮数上限',
          '新目标和达到上限后手动追加的轮数。自动继续会消耗模型额度。',
        )}
        {number('subagentLimit', '单会话子 Agent 上限', '同时受「内置能力」中的全局并发上限约束。')}
        {number(
          'backgroundLimit',
          '单会话后台任务上限',
          '后台命令和后台子 Agent 共享额度，降低上限不会中断已运行的任务。',
        )}
        {toggle(
          'stopSubagents',
          '停止回答时停止后台子 Agent',
          '同时停止当前会话派出的后台子 Agent。',
        )}
        {toggle(
          'stopCommands',
          '停止回答时停止后台命令',
          '同时中断当前会话启动的后台命令，包括开发服务器。',
        )}
      </SettingsGroup>
    </div>
  );
}
