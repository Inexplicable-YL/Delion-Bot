import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { errorMessage } from '../../../core/protocol/contract';
import { sessionPreferencesSchema } from '../../../core/protocol/session-preferences';
import { Button } from '../../../ui/Button';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Switch } from '../../../ui/Switch';
import { Textarea } from '../../../ui/Textarea';
import { showToast } from '../../../ui/Toast';
import { useChatDisplay } from '../../chat/view';
import { NumberRow, type NumberKey, type SavePreferences } from './agent/SessionRows';
import { useSessionPreferences } from './agent/use-session-preferences';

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

export function FeaturesSection() {
  const { data, error, save, isPending } = useSessionPreferences();
  const display = useChatDisplay();

  if (!data)
    return (
      <div className="grid gap-10">
        <SectionHeader title={i18nT('settings.features')} />
        {error && (
          <p role="alert" className="py-2 text-ui-callout text-danger">
            {errorMessage(error)}
          </p>
        )}
      </div>
    );

  const number = (name: NumberKey, title: string, description: string) => (
    <NumberRow name={name} title={title} description={description} value={data[name]} save={save} />
  );

  const toggle = (
    name: 'stopCommands' | 'stopSubagents' | 'autoCompact',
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

  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('settings.features')} />
      <SettingsGroup title={i18nT('settings.agent_execution_settings')} settingId="execution">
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
    </div>
  );
}
