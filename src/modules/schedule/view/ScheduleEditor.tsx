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
  type ScheduleTask,
} from '../contract';
import type { CalendarEventColor } from '../../todo/contract';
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
  minutes: '分钟',
  hours: '小时',
  daily: '天',
  weekdays: '周',
  weekly: '周',
  monthly: '个月',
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
        aria-label="标记颜色"
        className="grid size-control-xs place-items-center rounded-pill hover:bg-hover touch:size-control-lg"
        title="标记颜色"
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
          aria-label="标记颜色"
        >
          {schedulePalette.map(({ key, label }) => (
            <button
              aria-label={label}
              aria-pressed={value === key}
              className="grid size-control-xs place-items-center rounded-pill hover:bg-hover touch:size-control-lg"
              key={key}
              onClick={() => onChange(key)}
              title={label}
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
      if (!parsed.success) throw new Error('请填写任务名称、指令和执行位置');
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
  const timingIssue = !validWeekdays ? '请至少选择一天。' : previewIssue;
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
              aria-label="任务名称"
              className="pl-3 pr-9"
              value={draft.title}
              maxLength={200}
              required
              size="lg"
              placeholder="任务名称"
              onChange={(event) => change({ title: event.currentTarget.value })}
            />
            <div className="absolute inset-y-0 right-0.5 flex items-center">
              <ColorPicker value={draft.color} onChange={(color) => change({ color })} />
            </div>
          </div>
          <Textarea
            aria-label="给 Agent 的指令"
            value={draft.prompt}
            maxLength={20_000}
            required
            className="min-h-40 resize-none"
            placeholder="写下每次运行时希望 Agent 完成的事"
            onChange={(event) => change({ prompt: event.currentTarget.value })}
          />
          <SettingsGroup>
            {task && scheduleStatus(task) !== 'ended' && (
              <RuleRow title="启用">
                <Switch
                  label="启用任务"
                  checked={draft.enabled}
                  disabled={disabled}
                  onChange={(enabled) => change({ enabled })}
                />
              </RuleRow>
            )}
            <RuleRow title="重复频率">
              <Select
                disabled={disabled}
                value={draft.frequency}
                onValueChange={(value) =>
                  change({ frequency: value as ScheduleDraft['frequency'] })
                }
              >
                <SelectTrigger className="text-ui-body font-normal" aria-label="重复频率">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" collisionBoundary={dialogBoundary}>
                  {scheduleFrequencies.map((value) => (
                    <SelectItem key={value} value={value}>
                      {frequencyLabels[value]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </RuleRow>
            {draft.frequency in intervals && (
              <RuleRow title="重复间隔">
                <StepperControl
                  label="重复间隔"
                  variant="regular"
                  display={String(draft.interval)}
                  canDecrease={!disabled && draft.interval > 1}
                  canIncrease={!disabled && draft.interval < 999}
                  input={{
                    unit: intervals[draft.frequency as keyof typeof intervals],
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
              <RuleRow title="星期">
                <div className="flex flex-wrap justify-end gap-1" role="group" aria-label="星期">
                  {scheduleWeekdays.map((day) => (
                    <Button
                      key={day}
                      size="icon-sm"
                      className="text-ui-body font-normal"
                      aria-label={`星期${weekdayLabels[day]}`}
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
                      {weekdayLabels[day]}
                    </Button>
                  ))}
                </div>
              </RuleRow>
            )}
            {draft.frequency === 'monthly' && (
              <RuleRow title="每月日期">
                <StepperControl
                  label="每月日期"
                  variant="regular"
                  display={String(draft.monthDay)}
                  canDecrease={!disabled && draft.monthDay > 1}
                  canIncrease={!disabled && draft.monthDay < 31}
                  input={{
                    unit: '日',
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
                <RuleRow title={draft.frequency === 'once' ? '日期' : '开始日期'}>
                  <ScheduleDatePicker
                    collisionBoundary={dialogBoundary}
                    value={draft.start.slice(0, 10)}
                    disabled={disabled}
                    onChange={(date) => change({ start: `${date}T${draft.start.slice(11)}` })}
                  />
                </RuleRow>
                <RuleRow title="时间">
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
                label="自定义规则"
                hint={
                  <span className="text-ui-body">
                    使用五字段 Cron 表达式，或输入包含时区的 DTSTART 和 RRULE。
                  </span>
                }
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
              高级
            </Button>
            {advanced && (
              <SettingsGroup>
                <RuleRow title="发送到">
                  <Select
                    value={draft.target}
                    disabled={disabled}
                    onValueChange={(value) => change({ target: value as ScheduleDraft['target'] })}
                  >
                    <SelectTrigger className="text-ui-body font-normal" aria-label="发送到">
                      <SelectValue>{targetLabels[draft.target]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end" collisionBoundary={dialogBoundary}>
                      {Object.entries(targetLabels).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuleRow>
                <RuleRow title="关联工作区">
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
                    <SelectTrigger className="text-ui-body font-normal" aria-label="关联工作区">
                      <SelectValue>
                        {project?.name ?? (draft.projectId ? '项目不可用' : '随聊')}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end" collisionBoundary={dialogBoundary} className="w-48">
                      <SelectItem value="general">随聊</SelectItem>
                      {projects.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                      {draft.projectId && !project && (
                        <SelectItem value={draft.projectId}>项目不可用</SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                </RuleRow>
                {draft.target === 'existing' && (
                  <RuleRow title="目标对话">
                    {sessions.isError ? (
                      <Button size="sm" variant="secondary" onClick={() => void sessions.refetch()}>
                        重试读取对话
                      </Button>
                    ) : (
                      <Select
                        disabled={disabled || sessions.isPending}
                        value={draft.sessionId}
                        onValueChange={(sessionId) => change({ sessionId })}
                      >
                        <SelectTrigger className="text-ui-body font-normal" aria-label="目标对话">
                          <SelectValue
                            placeholder={
                              sessions.isPending
                                ? '正在读取…'
                                : sessionOptions.length
                                  ? '选择对话'
                                  : '暂无可用对话'
                            }
                          >
                            {draft.sessionId ? sessionName || '对话不可用' : undefined}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          align="end"
                          collisionBoundary={dialogBoundary}
                          className="w-64"
                        >
                          {sessionOptions.map((session) => (
                            <SelectItem key={session.sessionId} value={session.sessionId}>
                              {session.title || '新对话'}
                            </SelectItem>
                          ))}
                          {missingSession && (
                            <SelectItem value={draft.sessionId}>
                              {sessionName || '对话不可用'}
                            </SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    )}
                  </RuleRow>
                )}
                {zoneVisible && (
                  <RuleRow title="时区">
                    <ScheduleZonePicker
                      collisionBoundary={dialogBoundary}
                      value={draft.timeZone}
                      disabled={disabled}
                      onChange={(timeZone) => change({ timeZone })}
                    />
                  </RuleRow>
                )}
                <RuleRow title="权限">
                  <Select
                    value={draft.permission ?? 'inherit'}
                    disabled={disabled}
                    onValueChange={(value) =>
                      change({ permission: value === 'inherit' ? null : (value as PermissionMode) })
                    }
                  >
                    <SelectTrigger className="text-ui-body font-normal" aria-label="权限">
                      <SelectValue>
                        {draft.permission ? permissionLabels[draft.permission] : '跟随目标对话'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent
                      align="end"
                      collisionBoundary={dialogBoundary}
                      className="w-permission-options"
                    >
                      <SelectItem value="inherit">跟随目标对话</SelectItem>
                      {permissionModeSchema.options.map((value) => (
                        <SelectItem key={value} value={value}>
                          {permissionLabels[value]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </RuleRow>
                {draft.target === 'new' && (
                  <p className="py-2 text-ui-body text-ink-2">至少间隔一分钟创建运行对话。</p>
                )}
              </SettingsGroup>
            )}
          </div>
        </fieldset>
        {conflict && task && patch && (
          <div className="grid gap-2 rounded-control bg-inset p-3">
            <ErrorText size="sm">任务已在其他地方修改。复核后可重新保存。</ErrorText>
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
              保留修改并复核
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
                  ? `预计下次运行 ${formatScheduleDate(preview.data)}`
                  : '正在计算运行时间…'))}
          </p>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => (dirty ? reset() : onCancel?.())}
            disabled={disabled}
          >
            {task && dirty ? '放弃修改' : '取消'}
          </Button>
          <Button variant="accent" type="submit" disabled={saveDisabled}>
            {save.isPending ? '正在保存…' : task ? '保存修改' : '创建任务'}
          </Button>
        </div>
      </div>
    </form>
  );
}
