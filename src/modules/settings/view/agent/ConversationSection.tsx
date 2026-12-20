import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sessionPermissionLabels } from '../../../../core/protocol/agent';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  sessionPreferencesSchema,
  type SessionPreferences,
} from '../../../../core/protocol/session-preferences';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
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
import { Textarea } from '../../../../ui/Textarea';
import { showToast } from '../../../../ui/Toast';
import { llmClient } from '../client';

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
        className="w-20 text-center tabular-nums"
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
              title: i18nT('settings.please_enter_an_integer', {
                value0: schema.minValue,
                value1: schema.maxValue,
              }),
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

type SavePreferences = (
  patch: Partial<SessionPreferences>,
  options?: { onSuccess?: () => void },
) => void;

function ReviewRules({
  value,
  save,
  isPending,
}: {
  value: string;
  save: SavePreferences;
  isPending: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="grid gap-3 py-3.5" data-setting-id="review-rules">
      <h3 className="text-ui-body text-ink">{i18nT('settings.custom_review_criteria')}</h3>
      <Textarea
        aria-label={i18nT('settings.custom_review_criteria')}
        className="min-h-28 resize-y px-4 py-3"
        disabled={isPending}
        maxLength={2000}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={i18nT('settings.enter_code_review_rules')}
        rows={5}
        value={draft ?? value}
      />
      <Button
        className="justify-self-end"
        disabled={isPending || draft === null || draft === value}
        onClick={() =>
          save(
            { reviewRules: draft ?? value },
            {
              onSuccess: () => {
                setDraft(null);
                showToast({ variant: 'success', title: i18nT('settings.saved') });
              },
            },
          )
        }
        size="sm"
        variant="secondary"
      >
        {i18nT('settings.save')}
      </Button>
    </div>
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

  const questionRow = (
    name: 'questionPolicy' | 'goalQuestionPolicy' | 'planQuestionPolicy',
    title: string,
  ) => (
    <SettingRow
      settingId={name}
      title={title}
      description={
        {
          block: i18nT('settings.pause_the_task_and'),
          skip:
            name === 'goalQuestionPolicy'
              ? i18nT('settings.wait_up_to_60')
              : i18nT('settings.continue_working_independently_after'),

          auto: i18nT('settings.the_agent_decides_whether'),
        }[data[name]]
      }
    >
      <SegmentedControl
        aria-label={title}
        options={sessionPreferencesSchema.shape.questionPolicy.options}
        value={data[name]}
        labels={{
          block: i18nT('settings.blocking'),
          skip: i18nT('settings.skip'),
          auto: i18nT('settings.auto'),
        }}
        onChange={(value) => save({ [name]: value })}
      />
    </SettingRow>
  );

  const number = (name: NumberKey, title: string, description: string) => (
    <NumberRow name={name} title={title} description={description} value={data[name]} save={save} />
  );

  const toggle = (
    name: 'nativeDelete' | 'generateTitle' | 'stopCommands' | 'stopSubagents' | 'autoCompact',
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
    <>
      <SettingsGroup title={i18nT('settings.session_management')} settingId="conversation">
        {displayRow(
          'expandTrace',
          i18nT('settings.default_expansion_execution_process'),
          i18nT('settings.expand_the_thoughts_and'),
        )}
        {displayRow('showContext', i18nT('settings.show_context_window_usage'))}
        {displayRow(
          'plainText',
          i18nT('settings.plain_text_editor'),
          i18nT('settings.keep_the_original_markdown'),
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
        {number(
          'subagentLimit',
          i18nT('settings.sub_agent_concurrency_upper'),
          i18nT('settings.the_number_of_sub_2'),
        )}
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
        {toggle(
          'generateTitle',
          i18nT('settings.automatically_generate_titles'),
          i18nT('settings.use_the_model_to'),
        )}
      </SettingsGroup>
      <SettingsGroup title={i18nT('settings.preferences')} settingId="preferences">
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
        {toggle(
          'autoCompact',
          i18nT('settings.automatic_compression_context'),
          i18nT('settings.summarize_early_messages_when'),
        )}
        {number(
          'keepRecentTokens',
          i18nT('settings.keep_recent_content'),
          i18nT('settings.the_amount_of_recent'),
        )}
        {number(
          'retries',
          i18nT('settings.automatic_retries'),
          i18nT('settings.retry_when_a_model'),
        )}
        {data.retries > 0 &&
          number(
            'retryDelay',
            i18nT('settings.first_retry_wait_time'),
            i18nT('settings.the_unit_is_seconds'),
          )}
        {data.retries > 0 &&
          number(
            'retryAfterLimit',
            i18nT('settings.the_upper_limit_of_2'),
            i18nT('settings.when_limiting_current_retry'),
          )}

        {number(
          'goalRounds',
          i18nT('settings.target_round_limit'),
          i18nT('settings.new_targets_and_manually'),
        )}
        {number(
          'backgroundLimit',
          i18nT('settings.single_session_background_task'),
          i18nT('settings.background_commands_and_background'),
        )}
        {toggle(
          'stopSubagents',
          i18nT('settings.stop_the_background_sub'),
          i18nT('settings.at_the_same_time'),
        )}
        {toggle(
          'stopCommands',
          i18nT('settings.stop_background_command_when'),
          i18nT('settings.also_interrupts_background_commands'),
        )}
        {number(
          'backgroundTimeout',
          i18nT('settings.maximum_running_time_of'),
          i18nT('settings.the_unit_is_minutes'),
        )}
        {number(
          'outputRateLimit',
          i18nT('settings.command_output_rate_upper'),
          i18nT('settings.the_unit_is_mib'),
        )}
        {number(
          'outputLimit',
          i18nT('settings.the_upper_limit_of'),
          i18nT('settings.the_unit_is_mib_2'),
        )}
      </SettingsGroup>
      <SettingsGroup
        title={i18nT('settings.question_settings')}
        settingId="questions"
        description={i18nT('settings.for_general_questions_only')}
      >
        {questionRow('questionPolicy', i18nT('settings.global_default'))}
        {questionRow('goalQuestionPolicy', i18nT('settings.target_mode'))}
        {questionRow('planQuestionPolicy', i18nT('settings.planning_mode'))}
      </SettingsGroup>
      <SettingsGroup
        title={i18nT('settings.code_review')}
        description={i18nT('settings.customize_the_execution_method')}
        settingId="code-review"
      >
        <SettingRow settingId="review-mode" title={i18nT('settings.review_method')}>
          <Select
            disabled={isPending}
            value={data.reviewMode}
            onValueChange={(value) =>
              save({ reviewMode: sessionPreferencesSchema.shape.reviewMode.parse(value) })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.review_method')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inline">{i18nT('settings.current_session')}</SelectItem>
              <SelectItem value="subagent">{i18nT('settings.sub_agent')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          settingId="changes-card"
          title={i18nT('settings.conversation_flow_review_card')}
          description={i18nT('settings.adjust_whether_the_dialog')}
        >
          <Select
            value={display.changesCard}
            onValueChange={(value) =>
              useChatDisplay.setState({ changesCard: value === 'compact' ? 'compact' : 'detailed' })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.conversation_flow_review_card')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact">{i18nT('settings.simple')}</SelectItem>
              <SelectItem value="detailed">{i18nT('settings.detailed')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <ReviewRules value={data.reviewRules} save={save} isPending={isPending} />
      </SettingsGroup>
      <SettingsGroup title={i18nT('settings.file_deletion')}>
        {toggle(
          'nativeDelete',
          i18nT('settings.use_native_removal_tools'),
          i18nT('settings.local_files_are_moved'),
        )}
      </SettingsGroup>
    </>
  );
}
