import { create } from 'zustand';
import type {
  ScheduleFields,
  ScheduleTask,
  ScheduleTiming,
  ScheduleTarget,
  scheduleWeekdays,
} from '../contract';
import type { CalendarEventColor } from '../../todo/contract';
import type { PermissionMode } from '../../../core/protocol/agent';
import { localDateTime, localTimeZone } from './schedule-format';

export interface ScheduleDraft {
  title: string;
  prompt: string;
  frequency: ScheduleTiming['frequency'];
  start: string;
  interval: number;
  weekdays: (typeof scheduleWeekdays)[number][];
  monthDay: number;
  rule: string;
  timeZone: string;
  target: ScheduleTarget['kind'];
  projectId: string | null;
  sessionId: string;
  color: CalendarEventColor;
  permission: PermissionMode | null;
  enabled: boolean;
}

export function scheduleDraft(task?: ScheduleTask): ScheduleDraft {
  const timing = task?.timing;
  const preset = timing?.frequency === 'custom' ? undefined : timing;
  const start = preset?.start ?? localDateTime(new Date(Date.now() + 10 * 60_000));
  return {
    title: task?.title ?? '',
    prompt: task?.prompt ?? '',
    frequency: timing?.frequency ?? 'daily',
    start,
    interval: preset?.interval ?? 1,
    weekdays: preset?.weekdays ?? ['MO'],
    monthDay: preset?.monthDay ?? Number(start.slice(8, 10)),
    rule: timing?.frequency === 'custom' ? timing.rule : '',
    timeZone: timing?.timeZone ?? localTimeZone,
    target: task?.target.kind ?? 'reused',
    projectId:
      task?.target.kind === 'existing'
        ? (task.session?.projectId ?? null)
        : (task?.target.projectId ?? null),
    sessionId: task?.target.kind === 'existing' ? task.target.sessionId : '',
    color: task?.color ?? 'slate',
    permission: task?.permission ?? null,
    enabled: task?.enabled ?? true,
  };
}

export function timingFromDraft(draft: ScheduleDraft): ScheduleTiming {
  const { frequency, start, interval, timeZone, weekdays, monthDay, rule } = draft;
  if (frequency === 'custom') {
    return { frequency, rule: rule.trim(), ...(!/^DTSTART/i.test(rule.trim()) && { timeZone }) };
  }
  return { frequency, start, interval, timeZone, weekdays, monthDay };
}

export function targetFromDraft(draft: ScheduleDraft): ScheduleTarget {
  return draft.target === 'existing'
    ? { kind: 'existing', sessionId: draft.sessionId }
    : { kind: draft.target, projectId: draft.projectId };
}

export function draftPatch(draft: ScheduleDraft, base: ScheduleTask) {
  const timing = timingFromDraft(draft);
  const target = targetFromDraft(draft);
  const original = scheduleDraft(base);
  const patch: Partial<ScheduleFields> & { enabled?: boolean } = {};
  if (draft.title.trim() !== base.title) patch.title = draft.title.trim();
  if (draft.prompt.trim() !== base.prompt) patch.prompt = draft.prompt.trim();
  if (JSON.stringify(timing) !== JSON.stringify(timingFromDraft(original))) patch.timing = timing;
  if (JSON.stringify(target) !== JSON.stringify(base.target)) patch.target = target;
  if (draft.color !== base.color) patch.color = draft.color;
  if (draft.permission !== base.permission) patch.permission = draft.permission;
  if (draft.enabled !== base.enabled) patch.enabled = draft.enabled;
  return patch;
}

interface DraftEntry {
  draft: ScheduleDraft;
  base?: ScheduleTask;
}

export const useScheduleDrafts = create<{
  entries: Record<string, DraftEntry>;
  put(id: string, entry: DraftEntry): void;
  clear(id: string): void;
}>((set) => ({
  entries: {},
  put: (id, entry) => set((state) => ({ entries: { ...state.entries, [id]: entry } })),
  clear: (id) =>
    set((state) => {
      const entries = { ...state.entries };
      delete entries[id];
      return { entries };
    }),
}));
