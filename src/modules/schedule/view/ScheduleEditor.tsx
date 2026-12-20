import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { permissionModeSchema, type PermissionMode } from '../../../core/protocol/agent';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { CollapseChevron } from '../../../ui/Collapse';
import { cn } from '../../../ui/cn';
import { Field } from '../../../ui/Field';
import { Input } from '../../../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { StepperControl } from '../../../ui/Stepper';
import { Switch } from '../../../ui/Switch';
import { Textarea } from '../../../ui/Textarea';
import { useNow } from '../../../ui/use-now';
import { useWorkspaceStore } from '../../workspace/view';
import {
  scheduleFieldsSchema,
  scheduleFrequencies,
  scheduleTimingSchema,
  scheduleWeekdays,
  type CalendarEventColor,
  type ScheduleTask,
} from '../contract';
import { scheduleClient, scheduleListQuery } from './client';
import {
  draftPatch,
  scheduleDraft,
  targetFromDraft,
  timingFromDraft,
  useScheduleDrafts,
  type ScheduleDraft,
} from './drafts';
import {
  formatScheduleDate,
  frequencyLabels,
  localDateTime,
  localTimeZone,
  permissionLabels,
  scheduleStatus,
  targetLabels,
  weekdayLabels,
} from './schedule-format';
import { ScheduleDatePicker, ScheduleTimePicker, ScheduleZonePicker } from './SchedulePickers';
import { schedulePalette } from './schedule-color';

const intervals = {
  minutes: 'schedule.minutes',
  hours: 'schedule.hours',
  daily: 'schedule.day',
  weekdays: 'schedule.week',
  weekly: 'schedule.week',
  monthly: 'schedule.months',
};

function ColorPicker({
  value,
  onChange,
}: {
  value: CalendarEventColor;
  onChange: (value: CalendarEventColor) => void;
}) {
  return (
    <div className="group/color relative shrink-0">
      <button
        aria-label={i18nT('schedule.marker_color')}
        className="grid size-control-xs place-items-center rounded-pill hover:bg-hover touch:size-control-lg"
        title={i18nT('schedule.marker_color')}
        type="button"
      >
        <span
          aria-hidden="true"
          className="size-5 rounded-pill shadow-hairline"
          style={{ backgroundColor: `var(--cal-${value}-swatch)` }}
        />
      </button>
      <div className="absolute top-full right-0 z-popover hidden w-max pt-1 group-focus-within/color:flex group-hover/color:flex">
        <div
          className="flex items-center gap-1 rounded-control popup-surface bg-surface p-1 shadow-raised"
          role="group"
          aria-label={i18nT('schedule.marker_color')}
        >
          {schedulePalette.map(({ key, label }) => (
            <button
              aria-label={i18nT(label)}
              aria-pressed={value === key}
              className="grid size-control-xs place-items-center rounded-pill hover:bg-hover touch:size-control-lg"
              key={key}
              onClick={() => onChange(key)}
              title={i18nT(label)}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'size-5 rounded-pill shadow-hairline',
                  value === key && 'ring-2 ring-accent-ink ring-offset-2 ring-offset-surface',
                )}
                style={{ backgroundColor: `var(--cal-${key}-swatch)` }}
              />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function RuleRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-row-regular flex-wrap items-center justify-between gap-x-app-gap gap-y-2 border-b border-line py-2 last:border-0">
      <span className="text-ui-body">{title}</span>
      <div className="ml-auto flex min-w-0 max-w-full justify-end">{children}</div>
    </div>
  );
}

export function ScheduleEditor({
  dialogBoundary,
  task,
  locked,
  onSaved,
  onCancel,
}: {
  dialogBoundary: HTMLDivElement | null;
  task?: ScheduleTask;
  locked: boolean;
  onSaved?: (task: ScheduleTask) => void;
  onCancel?: () => void;
}) {
  const key = task?.id ?? 'create';
  const queryClient = useQueryClient();
  const entry = useScheduleDrafts((state) => state.entries[key]);
  const [initial] = useState(() => scheduleDraft());
  const base = entry?.base ?? task;
  const draft = entry?.draft ?? (task ? scheduleDraft(task) : initial);
  const [advanced, setAdvanced] = useState(() => draft.timeZone !== localTimeZone);
  const change = (next: Partial<ScheduleDraft>) => {
    const value = { ...draft, ...next };
    const drafts = useScheduleDrafts.getState();
    if (base && Object.keys(draftPatch(value, base)).length === 0) drafts.clear(key);
    else drafts.put(key, { draft: value, base });
  };
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const projects = entries.filter((item) => item.kind === 'project');
  const project = projects.find((item) => item.id === draft.projectId);
  const sessions = useQuery({
    queryKey: ['schedule', 'sessions', draft.projectId],
    queryFn: () => scheduleClient.sessions(draft.projectId),
    enabled: draft.target === 'existing',
  });
  const sessionOptions = sessions.data ?? [];
  const missingSession =
    draft.sessionId &&
    sessions.isSuccess &&
    !sessionOptions.some((session) => session.sessionId === draft.sessionId);
  const sessionName =
    sessionOptions.find((session) => session.sessionId === draft.sessionId)?.title ||
    task?.session?.title;
  const timing = timingFromDraft(draft);
  const patch = base && draftPatch(draft, base);
  const timingChanged = !base || patch?.timing !== undefined;
  const conflict = base !== undefined && task?.revision !== base.revision;
  const dirty = entry !== undefined;
  const fixedInterval = draft.frequency === 'minutes' || draft.frequency === 'hours';
  const now = useNow(1_000, fixedInterval && timingChanged);
  const timingInput =
    fixedInterval && timingChanged
      ? { ...timing, start: localDateTime(new Date(now), draft.timeZone) }
      : timing;
  const checkedTiming = scheduleTimingSchema.safeParse(timingInput);
  const validWeekdays = draft.frequency !== 'weekly' || draft.weekdays.length > 0;
  const preview = useQuery({
    queryKey: ['schedule', 'preview', timingInput],
    queryFn: () => scheduleClient.preview(timingInput),
    enabled: timingChanged && checkedTiming.success && validWeekdays,
    placeholderData: keepPreviousData,
  });
  const parsed = scheduleFieldsSchema.safeParse({
    ...draft,
    timing,
    target: targetFromDraft(draft),
  });
  const save = useMutation({
    mutationFn: () => {
      if (!parsed.success) throw new Error(i18nT('schedule.please_fill_in_the'));
      const nextTiming =
        fixedInterval && timingChanged
          ? { ...timing, start: localDateTime(new Date(), draft.timeZone) }
          : timing;
      return base
        ? scheduleClient.edit({
            id: base.id,
            revision: base.revision,
            patch: { ...patch, ...(timingChanged && { timing: nextTiming }) },
          })
        : scheduleClient.create({ ...parsed.data, timing: nextTiming });
    },
    onSuccess: (result) => {
      queryClient.setQueryData<ScheduleTask[]>(scheduleListQuery.queryKey, (tasks) => [
        ...(tasks ?? []).filter((item) => item.id !== result.id),
        result,
      ]);
      useScheduleDrafts.getState().clear(key);
      void queryClient.invalidateQueries({ queryKey: scheduleListQuery.queryKey });
      onSaved?.(result);
    },
  });
  const disabled = locked || save.isPending;
  const zoneVisible = draft.frequency !== 'custom' || !/^DTSTART/i.test(draft.rule.trim());
  const previewIssue = timingChanged && preview.isError ? errorMessage(preview.error) : null;
  const timingIssue = !validWeekdays ? i18nT('schedule.please_select_at_least_2') : previewIssue;
  const saveDisabled =
    disabled ||
    conflict ||
    !parsed.success ||
    !validWeekdays ||
    (base !== undefined && !dirty) ||
    (timingChanged && (!preview.isSuccess || preview.isPlaceholderData));
  const reset = () => {
    save.reset();
    useScheduleDrafts.getState().clear(key);
    if (!task) onCancel?.();
  };
  return (
    <form
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saveDisabled) save.mutate();
      }}
    >
      <div
        data-slot="schedule-editor-content"
        className="grid min-h-0 min-w-0 gap-app-gap overflow-y-auto px-card-ui pt-4 pb-2"
      >
        <fieldset className="@container grid min-w-0 gap-app-gap" disabled={disabled}>
          <div className="relative">
            <Input
              aria-label={i18nT('schedule.task_name')}
              className="pl-3 pr-9"
              value={draft.title}
              maxLength={200}
              required
              size="lg"
              placeholder={i18nT('schedule.task_name')}
              onChange={(event) => change({ title: event.currentTarget.value })}
            />
            <div className="absolute inset-y-0 right-0.5 flex items-center">
              <ColorPicker value={draft.color} onChange={(color) => change({ color })} />
            </div>
          </div>
          <Textarea
            aria-label={i18nT('schedule.instructions_to_agent')}
            value={draft.prompt}
            maxLength={20_000}
            required
            className="min-h-40 resize-none"
            placeholder={i18nT('schedule.write_down_what_you')}
            onChange={(event) => change({ prompt: event.currentTarget.value })}
          />
          <SettingsGroup>
            {task && scheduleStatus(task) !== 'ended' && (
              <RuleRow title={i18nT('schedule.enable')}>
                <Switch
                  label={i18nT('schedule.enable_task')}
                  checked={draft.enabled}
                  disabled={disabled}
                  onChange={(enabled) => change({ enabled })}
                />
              </RuleRow>
            )}
            <RuleRow title={i18nT('schedule.repetition_frequency')}>
              <Select
                disabled={disabled}
                value={draft.frequency}
                onValueChange={(value) =>
                  change({ frequency: value as ScheduleDraft['frequency'] })
                }
              >
                <SelectTrigger
                  className="text-ui-body font-normal"
                  aria-label={i18nT('schedule.repetition_frequency')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" collisionBoundary={dialogBoundary}>
                  {scheduleFrequencies.map((value) => (
                    <SelectItem key={value} value={value}>
                      {i18nT(frequencyLabels[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </RuleRow>
            {draft.frequency in intervals && (
              <RuleRow title={i18nT('schedule.repeat_interval')}>
                <StepperControl
                  label={i18nT('schedule.repeat_interval')}
                  variant="regular"
                  display={String(draft.interval)}
                  canDecrease={!disabled && draft.interval > 1}
                  canIncrease={!disabled && draft.interval < 999}
                  input={{
                    unit: i18nT(intervals[draft.frequency as keyof typeof intervals]),
                    value: draft.interval,
                    min: 1,
                    max: 999,
                    onChange: (interval) => change({ interval }),
                  }}
                  onStep={(delta) => change({ interval: draft.interval + delta })}
                />
              </RuleRow>
            )}
            {draft.frequency === 'weekly' && (
              <RuleRow title={i18nT('schedule.week_2')}>
                <div
                  className="flex flex-wrap justify-end gap-1"
                  role="group"
                  aria-label={i18nT('schedule.week_2')}
                >
                  {scheduleWeekdays.map((day) => (
                    <Button
                      key={day}
                      size="icon-sm"
                      className="text-ui-body font-normal"
                      aria-label={i18nT('schedule.week_3', {
                        value0: i18nT(weekdayLabels[day]),
                      })}
                      aria-pressed={draft.weekdays.includes(day)}
                      variant={draft.weekdays.includes(day) ? 'default' : 'secondary'}
                      onClick={() =>
                        change({
                          weekdays: scheduleWeekdays.filter((key) =>
                            key === day
                              ? !draft.weekdays.includes(key)
                              : draft.weekdays.includes(key),
                          ),
                        })
                      }
                    >
                      {i18nT(weekdayLabels[day])}
                    </Button>
                  ))}
                </div>
              </RuleRow>
            )}
            {draft.frequency === 'monthly' && (
              <RuleRow title={i18nT('schedule.monthly_date')}>
                <StepperControl
                  label={i18nT('schedule.monthly_date')}
                  variant="regular"
                  display={String(draft.monthDay)}
                  canDecrease={!disabled && draft.monthDay > 1}
                  canIncrease={!disabled && draft.monthDay < 31}
                  input={{
                    unit: i18nT('schedule.day_unit'),
                    value: draft.monthDay,
                    min: 1,
                    max: 31,
                    onChange: (monthDay) => change({ monthDay }),
                  }}
                  onStep={(delta) => change({ monthDay: draft.monthDay + delta })}
                />
              </RuleRow>
            )}
            {!fixedInterval && draft.frequency !== 'custom' && (
              <>
                <RuleRow
                  title={
                    draft.frequency === 'once'
                      ? i18nT('schedule.date')
                      : i18nT('schedule.start_date')
                  }
                >
                  <ScheduleDatePicker
                    collisionBoundary={dialogBoundary}
                    value={draft.start.slice(0, 10)}
                    disabled={disabled}
                    onChange={(date) => change({ start: `${date}T${draft.start.slice(11)}` })}
                  />
                </RuleRow>
                <RuleRow title={i18nT('schedule.time_2')}>
                  <ScheduleTimePicker
                    collisionBoundary={dialogBoundary}
                    value={draft.start.slice(11)}
                    seconds={draft.frequency !== 'daily'}
                    disabled={disabled}
                    onChange={(time) => change({ start: `${draft.start.slice(0, 10)}T${time}` })}
                  />
                </RuleRow>
              </>
            )}
            {draft.frequency === 'custom' && (
              <Field
                className="py-3"
                label={i18nT('schedule.custom_rules')}
                hint={<span className="text-ui-body">{i18nT('schedule.use_a_five_field')}</span>}
              >
                <Textarea
                  className="min-h-24 font-mono"
                  value={draft.rule}
                  maxLength={2000}
                  placeholder="0 9 * * 1-5"
                  onChange={(event) => change({ rule: event.currentTarget.value })}
                />
              </Field>
            )}
          </SettingsGroup>
          <div className="grid min-w-0 gap-app-gap">
            <Button
              aria-expanded={advanced}
              className="justify-self-start"
              onClick={() => setAdvanced(!advanced)}
              size="sm"
              variant="ghost"
            >
              <CollapseChevron open={advanced} />
              {i18nT('schedule.advanced')}
            </Button>
            {advanced && (
              <SettingsGroup>
                <RuleRow title={i18nT('schedule.send_to')}>
                  <Select
                    value={draft.target}
                    disabled={disabled}
                    onValueChange={(value) => change({ target: value as ScheduleDraft['target'] })}
                  >
                    <SelectTrigger
                      className="text-ui-body font-normal"
                      aria-label={i18nT('schedule.send_to')}
                    >
                      <SelectValue>{i18nT(targetLabels[draft.target])}</SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end" collisionBoundary={dialogBoundary}>
                      {Object.entries(targetLabels).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {i18nT(label)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuleRow>
                <RuleRow title={i18nT('schedule.associated_workspace')}>
                  <Select
                    disabled={disabled}
                    value={draft.projectId ?? 'general'}
                    onValueChange={(id) =>
                      change({
                        projectId: id === 'general' ? null : id,
                        sessionId: '',
                      })
                    }
                  >
                    <SelectTrigger
                      className="text-ui-body font-normal"
                      aria-label={i18nT('schedule.associated_workspace')}
                    >
                      <SelectValue>
                        {project?.name ??
                          (draft.projectId
                            ? i18nT('schedule.item_is_not_available')
                            : i18nT('schedule.general_chats'))}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end" collisionBoundary={dialogBoundary} className="w-48">
                      <SelectItem value="general">{i18nT('schedule.general_chats')}</SelectItem>
                      {projects.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                      {draft.projectId && !project && (
                        <SelectItem value={draft.projectId}>
                          {i18nT('schedule.item_is_not_available')}
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                </RuleRow>
                {draft.target === 'existing' && (
                  <RuleRow title={i18nT('schedule.target_conversation')}>
                    {sessions.isError ? (
                      <Button size="sm" variant="secondary" onClick={() => void sessions.refetch()}>
                        {i18nT('schedule.retry_reading_conversation')}
                      </Button>
                    ) : (
                      <Select
                        disabled={disabled || sessions.isPending}
                        value={draft.sessionId}
                        onValueChange={(sessionId) => change({ sessionId })}
                      >
                        <SelectTrigger
                          className="text-ui-body font-normal"
                          aria-label={i18nT('schedule.target_conversation')}
                        >
                          <SelectValue
                            placeholder={
                              sessions.isPending
                                ? i18nT('schedule.reading')
                                : sessionOptions.length
                                  ? i18nT('schedule.select_conversation')
                                  : i18nT('schedule.no_conversations_available_yet')
                            }
                          >
                            {draft.sessionId
                              ? sessionName || i18nT('schedule.conversation_is_unavailable')
                              : undefined}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          align="end"
                          collisionBoundary={dialogBoundary}
                          className="w-64"
                        >
                          {sessionOptions.map((session) => (
                            <SelectItem key={session.sessionId} value={session.sessionId}>
                              {session.title || i18nT('schedule.new_chat')}
                            </SelectItem>
                          ))}
                          {missingSession && (
                            <SelectItem value={draft.sessionId}>
                              {sessionName || i18nT('schedule.conversation_is_unavailable')}
                            </SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    )}
                  </RuleRow>
                )}
                {zoneVisible && (
                  <RuleRow title={i18nT('schedule.time_zone')}>
                    <ScheduleZonePicker
                      collisionBoundary={dialogBoundary}
                      value={draft.timeZone}
                      disabled={disabled}
                      onChange={(timeZone) => change({ timeZone })}
                    />
                  </RuleRow>
                )}
                <RuleRow title={i18nT('schedule.permissions')}>
                  <Select
                    value={draft.permission ?? 'inherit'}
                    disabled={disabled}
                    onValueChange={(value) =>
                      change({ permission: value === 'inherit' ? null : (value as PermissionMode) })
                    }
                  >
                    <SelectTrigger
                      className="text-ui-body font-normal"
                      aria-label={i18nT('schedule.permissions')}
                    >
                      <SelectValue>
                        {draft.permission
                          ? i18nT(permissionLabels[draft.permission])
                          : i18nT('schedule.follow_target_conversation')}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent
                      align="end"
                      collisionBoundary={dialogBoundary}
                      className="w-permission-options"
                    >
                      <SelectItem value="inherit">
                        {i18nT('schedule.follow_target_conversation')}
                      </SelectItem>
                      {permissionModeSchema.options.map((value) => (
                        <SelectItem key={value} value={value}>
                          {i18nT(permissionLabels[value])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuleRow>
                {draft.target === 'new' && (
                  <p className="py-2 text-ui-body text-ink-2">
                    {i18nT('schedule.create_running_conversations_at')}
                  </p>
                )}
              </SettingsGroup>
            )}
          </div>
        </fieldset>
        {conflict && task && patch && (
          <div className="grid gap-2 rounded-control bg-inset p-3">
            <ErrorText size="sm">{i18nT('schedule.the_mission_has_been')}</ErrorText>
            <Button
              variant="secondary"
              size="sm"
              className="justify-self-start"
              onClick={() => {
                const latest = scheduleDraft(task);
                useScheduleDrafts.getState().put(key, {
                  base: task,
                  draft: {
                    ...(patch.timing ? draft : latest),
                    title: patch.title ?? latest.title,
                    prompt: patch.prompt ?? latest.prompt,
                    target: patch.target ? draft.target : latest.target,
                    projectId: patch.target ? draft.projectId : latest.projectId,
                    sessionId: patch.target ? draft.sessionId : latest.sessionId,
                    enabled: patch.enabled === undefined ? latest.enabled : draft.enabled,
                  },
                });
              }}
            >
              {i18nT('schedule.keep_changes_and_review')}
            </Button>
          </div>
        )}
        {save.error && <ErrorText size="sm">{errorMessage(save.error)}</ErrorText>}
      </div>
      <div className="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-2 px-card-ui py-3">
        {timingChanged && (
          <p
            role={timingIssue ? 'alert' : 'status'}
            className={cn(
              'min-h-lh min-w-0 flex-1 wrap-anywhere text-ui-callout tabular-nums',
              timingIssue ? 'text-danger' : 'text-ink-2',
            )}
          >
            {timingIssue ||
              (checkedTiming.success &&
                (preview.data
                  ? i18nT('schedule.expected_next_run', {
                      value0: formatScheduleDate(preview.data),
                    })
                  : i18nT('schedule.calculating_elapsed_time')))}
          </p>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => (dirty ? reset() : onCancel?.())}
            disabled={disabled}
          >
            {task && dirty ? i18nT('schedule.abandon_changes') : i18nT('schedule.cancel')}
          </Button>
          <Button variant="accent" type="submit" disabled={saveDisabled}>
            {save.isPending
              ? i18nT('schedule.saving')
              : task
                ? i18nT('schedule.save_changes')
                : i18nT('schedule.create_task')}
          </Button>
        </div>
      </div>
    </form>
  );
}
