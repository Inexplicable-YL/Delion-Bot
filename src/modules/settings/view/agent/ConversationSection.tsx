import { t as i18nT } from '../../../../core/protocol/i18n';
import { useQuery } from '@tanstack/react-query';
import { sessionPermissionLabels } from '../../../../core/protocol/agent';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  sessionPreferencesSchema,
  type SessionPreferences,
} from '../../../../core/protocol/session-preferences';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import { useChatDisplay, useSendShortcuts, alternateShortcut } from '../../../chat/view';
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
import { llmClient } from '../client';
import { NumberRow, type SavePreferences } from './SessionRows';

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
                ? i18nT('settings.not_available_yet_will')
                : i18nT('settings.temporarily_unavailable_please_select'))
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

export function ConversationSection({
  data,
  save,
  isPending,
}: {
  data: SessionPreferences;
  save: SavePreferences;
  isPending: boolean;
}) {
  const display = useChatDisplay();
  const { queueKey, sendKey } = useSendShortcuts();
  const displayRow = (
    name: 'expandTrace' | 'showContext' | 'plainText',
    title: string,
    description?: string,
  ) => (
    <SettingRow settingId={name} title={title} description={description}>
      <Switch
        label={title}
        checked={display[name]}
        onChange={(value) => useChatDisplay.setState({ [name]: value })}
      />
    </SettingRow>
  );

  return (
    <>
      <SettingsGroup title={i18nT('settings.agent_conversation_settings')} settingId="conversation">
        {displayRow(
          'expandTrace',
          i18nT('settings.default_expansion_execution_process'),
          i18nT('settings.expand_the_thoughts_and'),
        )}
        <SettingRow
          title={i18nT('settings.agent_command_shell')}
          settingId="shell"
          description={i18nT('settings.it_only_takes_effect')}
        >
          <Select
            value={data.shell}
            disabled={isPending}
            onValueChange={(value) =>
              save({ shell: sessionPreferencesSchema.shape.shell.parse(value) })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.agent_command_shell')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">{i18nT('settings.automatic_selection')}</SelectItem>
              {window.nisyro?.platform === 'win32' ? (
                <>
                  <SelectItem value="cmd">cmd.exe</SelectItem>
                  <SelectItem value="powershell">Windows PowerShell</SelectItem>
                </>
              ) : (
                <>
                  <SelectItem value="bash">Bash</SelectItem>
                  <SelectItem value="sh">sh</SelectItem>
                </>
              )}
            </SelectContent>
          </Select>
        </SettingRow>
        <NumberRow
          name="subagentLimit"
          title={i18nT('settings.sub_agent_concurrency_upper')}
          description={i18nT('settings.the_number_of_sub_2')}
          value={data.subagentLimit}
          save={save}
        />
        <ModelSetting
          title={i18nT('settings.default_model')}
          settingId="default-model"
          fallback={i18nT('settings.follow_recently_used')}
          description={i18nT('settings.sessions_with_selected_models')}
          value={data.defaultModel}
          disabled={isPending}
          onChange={(defaultModel) => save({ defaultModel })}
        />
        <SettingRow
          settingId="default-permission"
          title={i18nT('settings.default_permissions')}
          description={i18nT('settings.full_access_requires_separate')}
        >
          <Select
            disabled={isPending}
            value={data.permission}
            onValueChange={(value) =>
              save({ permission: sessionPreferencesSchema.shape.permission.parse(value) })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.default_permissions')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sessionPreferencesSchema.shape.permission.options.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {i18nT(sessionPermissionLabels[mode])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          settingId="generateTitle"
          title={i18nT('settings.automatically_generate_titles')}
          description={i18nT('settings.use_the_model_to')}
        >
          <Switch
            label={i18nT('settings.automatically_generate_titles')}
            checked={data.generateTitle}
            disabled={isPending}
            onChange={(next) => save({ generateTitle: next })}
          />
        </SettingRow>
        <SettingRow
          settingId="nativeDelete"
          title={i18nT('settings.use_native_removal_tools')}
          description={i18nT('settings.local_files_are_moved')}
        >
          <Switch
            label={i18nT('settings.use_native_removal_tools')}
            checked={data.nativeDelete}
            disabled={isPending}
            onChange={(next) => save({ nativeDelete: next })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={i18nT('settings.input_box_settings')} settingId="composer">
        <SettingRow
          title={i18nT('settings.send_shortcut_key')}
          settingId="send-key"
          description={
            sendKey === 'Enter'
              ? i18nT('settings.press_shift_enter_to')
              : i18nT('settings.press_enter_to_break')
          }
        >
          <Select
            value={sendKey}
            onValueChange={(value) =>
              useSendShortcuts.setState({ sendKey: value === 'Enter' ? 'Enter' : 'Ctrl+Enter' })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.send_shortcut_key')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Enter">{i18nT('settings.press_enter')}</SelectItem>
              <SelectItem value="Ctrl+Enter">{i18nT('settings.press_ctrl_enter')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          title={i18nT('settings.follow_up_message_behavior')}
          settingId="follow-up"
          description={i18nT('settings.while_the_task_is', { value0: alternateShortcut(sendKey) })}
        >
          <SegmentedControl
            aria-label={i18nT('settings.follow_up_message_behavior')}
            options={['queue', 'insert'] as const}
            labels={{ queue: i18nT('settings.queue'), insert: i18nT('settings.send_now') }}
            value={queueKey === 'Enter' ? 'queue' : 'insert'}
            onChange={(mode) =>
              useSendShortcuts.setState({ queueKey: mode === 'queue' ? 'Enter' : 'Ctrl+Enter' })
            }
          />
        </SettingRow>
        {displayRow('showContext', i18nT('settings.show_context_window_usage'))}
        {displayRow(
          'plainText',
          i18nT('settings.plain_text_editor'),
          i18nT('settings.keep_the_original_markdown'),
        )}
      </SettingsGroup>
    </>
  );
}
