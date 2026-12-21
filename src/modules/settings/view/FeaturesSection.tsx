import { t as i18nT } from '../../../core/protocol/i18n';
import { errorMessage } from '../../../core/protocol/contract';
import { sessionPreferencesSchema } from '../../../core/protocol/session-preferences';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sessionPermissionLabels } from '../../../core/protocol/agent';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { ErrorText } from '../../../ui/Alert';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { ModelSetting } from './agent/ConversationSection';
import { capabilitiesClient } from './client';
import { useChatDisplay } from '../../chat/view';
import { useSchedulePreferences } from '../../schedule/view';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Switch } from '../../../ui/Switch';
import { NumberRow, type NumberKey } from './agent/SessionRows';
import { useSessionPreferences } from './agent/use-session-preferences';

function ProgrammaticTools() {
  const client = useQueryClient();
  const queryKey = ['capabilities', 'builtin'];
  const list = useQuery({
    queryKey,
    queryFn: () => capabilitiesClient.listBuiltinCapabilities(),
    enabled: Boolean(window.nisyro),
  });
  const update = useMutation({
    mutationFn: (change: { name: string; enabled: boolean }) =>
      capabilitiesClient.setBuiltinCapability(change),
    onSuccess: (next) => client.setQueryData(queryKey, next),
  });
  const ptc = list.data?.find((item) => item.name === 'run_code');
  const scripts = list.data?.find((item) => item.name === 'save_run_code_script');
  const error = list.error ?? update.error;
  return (
    <>
      {ptc && (
        <SettingRow
          settingId="capabilities-ptc"
          title={i18nT(ptc.domainLabel)}
          description={i18nT(ptc.description)}
        >
          <Switch
            label={i18nT(ptc.domainLabel)}
            checked={ptc.enabled}
            disabled={update.isPending}
            onChange={(enabled) => update.mutate({ name: ptc.name, enabled })}
          />
        </SettingRow>
      )}
      {scripts && (
        <SettingRow
          nested
          settingId="capability-save_run_code_script"
          title={i18nT(scripts.label)}
          description={i18nT(scripts.description)}
        >
          <Switch
            label={i18nT(scripts.label)}
            checked={scripts.enabled}
            disabled={!ptc?.enabled || update.isPending}
            onChange={(enabled) => update.mutate({ name: scripts.name, enabled })}
          />
        </SettingRow>
      )}
      {error && <ErrorText>{errorMessage(error)}</ErrorText>}
    </>
  );
}

export function FeaturesSection() {
  const projectSuggestions = useChatDisplay((state) => state.projectSuggestions);
  const scheduleRecommendations = useSchedulePreferences((state) => state.recommendations);
  const { data, error, save, isPending } = useSessionPreferences();

  if (!data)
    return (
      <div className="grid gap-10">
        <h1 className="sr-only">{i18nT('settings.features')}</h1>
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
      <h1 className="sr-only">{i18nT('settings.features')}</h1>
      <SettingsGroup title={i18nT('settings.agent_execution_settings')} settingId="execution">
        <ProgrammaticTools />
        {toggle(
          'autoCompact',
          i18nT('settings.automatic_compression_context'),
          i18nT('settings.summarize_early_messages_when'),
        )}
      </SettingsGroup>
      <SettingsGroup title={i18nT('settings.new_session')} settingId="defaults">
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
      <SettingsGroup title={i18nT('settings.recommendations')} settingId="recommendations">
        <SettingRow
          settingId="project-suggestions"
          title={i18nT('settings.project_suggestions')}
          description={i18nT('settings.project_suggestions_description')}
        >
          <Switch
            label={i18nT('settings.project_suggestions')}
            checked={projectSuggestions}
            onChange={(next) => useChatDisplay.setState({ projectSuggestions: next })}
          />
        </SettingRow>
        <SettingRow
          settingId="schedule-recommendations"
          title={i18nT('settings.schedule_recommendations')}
          description={i18nT('settings.schedule_recommendations_description')}
        >
          <Switch
            label={i18nT('settings.schedule_recommendations')}
            checked={scheduleRecommendations}
            onChange={(next) => useSchedulePreferences.setState({ recommendations: next })}
          />
        </SettingRow>
      </SettingsGroup>
      <details data-setting-id="advanced" className="group/details min-w-0">
        <summary className="cursor-pointer list-none rounded-control px-card-ui focus-visible:shadow-focus group-open/details:mb-3">
          <h2 className="flex items-center gap-2 text-ui-title-3 font-medium text-ink">
            {i18nT('settings.advanced_execution')}
            <ChevronRightIcon className="size-4 shrink-0 text-ink-2 transition-transform duration-fast group-open/details:rotate-90" />
          </h2>
        </summary>
        <SettingsGroup>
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
      </details>
    </div>
  );
}
