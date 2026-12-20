import { getLocale, t as i18nT } from '../../../core/protocol/i18n';
import { randomUUID } from 'node:crypto';
import { errorMessage } from '../../../core/protocol/contract';
import { emit, hostPorts } from '../../../core/ports';
import {
  createScheduledChat,
  removeScheduleNotices,
  scheduledChat,
  sendScheduledMessage,
} from '../../chat';
import {
  scheduleContract,
  type ScheduleDelivery,
  type ScheduleFields,
  type ScheduleTask,
} from '../contract';
import { occurrenceTime, scheduleRule } from './recurrence';

type StoredTask = Omit<
  ScheduleTask,
  'lastDelivery' | 'running' | 'color' | 'permission' | 'updatedAt'
> & {
  color?: ScheduleTask['color'];
  permission?: ScheduleTask['permission'];
  updatedAt?: string;
};
type DeliveryRow = { task_id: string; data: string };
type JsonRow = { data: string };

const minimumInterval = 60_000;
const active = new Set<string>();
let scheduler: AbortController | undefined;
const database = () => hostPorts().database();

function readTask(id: string): StoredTask {
  const row = database().prepare('SELECT data FROM schedule_tasks WHERE id = ?').get(id) as
    JsonRow | undefined;
  if (!row) throw new Error(i18nT('schedule.automated_task_does_not'));
  return JSON.parse(row.data) as StoredTask;
}

function nextAllowed(delivery: ScheduleDelivery | null) {
  return delivery ? Date.parse(delivery.startedAt) + minimumInterval : 0;
}

function taskView(task: StoredTask): ScheduleTask {
  const row = database()
    .prepare(
      'SELECT data FROM schedule_deliveries WHERE task_id = ? ORDER BY started_at DESC LIMIT 1',
    )
    .get(task.id) as JsonRow | undefined;
  const lastDelivery = row ? (JSON.parse(row.data) as ScheduleDelivery) : null;
  return {
    ...task,
    color: task.color ?? 'slate',
    permission: task.permission ?? null,
    updatedAt: task.updatedAt ?? lastDelivery?.startedAt ?? null,
    nextAt:
      task.enabled && task.nextAt
        ? new Date(Math.max(Date.parse(task.nextAt), nextAllowed(lastDelivery))).toISOString()
        : null,
    lastDelivery,
    running: active.has(task.id) || lastDelivery?.status === 'pending',
  };
}

export function listSchedules(): ScheduleTask[] {
  const rows = database().prepare('SELECT data FROM schedule_tasks').all() as JsonRow[];
  return rows
    .map(({ data }) => taskView(JSON.parse(data) as StoredTask))
    .sort(
      (a, b) => (a.nextAt ?? 'z').localeCompare(b.nextAt ?? 'z') || a.title.localeCompare(b.title),
    );
}

export function getSchedule(id: string) {
  return taskView(readTask(id));
}

export function scheduleHistory({ id, offset }: { id: string; offset: number }) {
  const limit = 20;
  const rows = database()
    .prepare(
      'SELECT data FROM schedule_deliveries WHERE task_id = ? ORDER BY started_at DESC LIMIT ? OFFSET ?',
    )
    .all(id, limit + 1, offset) as JsonRow[];
  return {
    items: rows.slice(0, limit).map(({ data }) => JSON.parse(data) as ScheduleDelivery),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

export function scheduleOccurrences({ from, to }: { from: string; to: string }) {
  const start = new Date(from);
  const end = Date.parse(to);
  const now = Date.now();
  const runs: { id: string; firstAt: string; lastAt: string }[] = [];
  for (const task of listSchedules()) {
    const floor = task.nextAt ? Date.parse(task.nextAt) : task.enabled ? null : now;
    const rule = scheduleRule(task.timing);
    for (
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      day.getTime() < end;
      day.setDate(day.getDate() + 1)
    ) {
      const dayEnd = new Date(day);
      dayEnd.setDate(dayEnd.getDate() + 1);
      const cursor = floor === null ? day.getTime() - 1 : Math.max(day.getTime() - 1, floor - 1);
      const upcoming = rule.next(new Date(cursor))?.epochMilliseconds ?? null;
      const first = upcoming ?? (task.nextAt ? floor : null);
      if (first === null || first < day.getTime() || first >= dayEnd.getTime()) continue;
      const previous = rule.previous(dayEnd)?.epochMilliseconds ?? null;
      runs.push({
        id: task.id,
        firstAt: new Date(first).toISOString(),
        lastAt: new Date(Math.max(previous ?? first, first)).toISOString(),
      });
    }
  }
  return runs;
}

function writeTask(task: StoredTask) {
  database()
    .prepare(
      `INSERT INTO schedule_tasks (id, next_at, data) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET next_at=excluded.next_at, data=excluded.data`,
    )
    .run(task.id, task.enabled ? task.nextAt : null, JSON.stringify(task));
}

function publish() {
  emit(scheduleContract, 'state', undefined);
  emit(scheduleContract, 'history', undefined);
}

export function initialOccurrence(timing: ScheduleFields['timing']) {
  const nextAt = occurrenceTime(scheduleRule(timing).next(new Date()));
  if (!nextAt) throw new Error(i18nT('schedule.please_select_a_future'));
  return nextAt;
}

function resolveTarget(target: ScheduleFields['target']) {
  if (target.kind === 'existing') return scheduledChat(target.sessionId);
  if (target.projectId !== null && !hostPorts().projects.find(target.projectId))
    throw new Error(i18nT('schedule.the_selected_item_no'));
  return null;
}

export function createSchedule(fields: ScheduleFields) {
  const task: StoredTask = {
    ...fields,
    id: randomUUID(),
    revision: 0,
    enabled: true,
    nextAt: initialOccurrence(fields.timing),
    session: resolveTarget(fields.target),
    updatedAt: new Date().toISOString(),
  };
  writeTask(task);
  publish();
  return taskView(task);
}

function editableTask(id: string) {
  const task = readTask(id);
  if (taskView(task).running) throw new Error(i18nT('schedule.please_wait_for_this'));
  return task;
}

export function editSchedule({
  id,
  revision,
  patch,
}: {
  id: string;
  revision: number;
  patch: Partial<ScheduleFields> & { enabled?: boolean };
}) {
  const task = editableTask(id);
  if (task.revision !== revision) throw new Error(i18nT('schedule.the_task_has_been'));
  const changedTiming =
    patch.timing !== undefined && JSON.stringify(patch.timing) !== JSON.stringify(task.timing);
  const changedTarget =
    patch.target !== undefined && JSON.stringify(patch.target) !== JSON.stringify(task.target);
  const updated: StoredTask = {
    ...task,
    ...patch,
    revision: task.revision + 1,
    updatedAt: new Date().toISOString(),
    session: changedTarget && patch.target ? resolveTarget(patch.target) : task.session,
    nextAt:
      changedTiming && patch.timing
        ? initialOccurrence(patch.timing)
        : patch.enabled && !task.enabled && task.nextAt
          ? (occurrenceTime(scheduleRule(task.timing).next(new Date())) ?? task.nextAt)
          : task.nextAt,
  };
  if (!updated.nextAt && patch.enabled) throw new Error(i18nT('schedule.the_task_has_ended'));
  writeTask(updated);
  publish();
  return taskView(updated);
}

export function removeSchedule(id: string) {
  editableTask(id);
  database().prepare('DELETE FROM schedule_tasks WHERE id = ?').run(id);
  removeScheduleNotices([id]);
  publish();
}

export function clearEndedSchedules() {
  const ids = listSchedules().filter((task) => task.enabled && !task.nextAt && !task.running);
  const remove = database().prepare('DELETE FROM schedule_tasks WHERE id = ?');
  database().transaction(() => {
    for (const task of ids) remove.run(task.id);
  })();
  removeScheduleNotices(ids.map((task) => task.id));
  publish();
  return ids.length;
}

function writeDelivery(taskId: string, delivery: ScheduleDelivery) {
  database()
    .prepare(
      `INSERT INTO schedule_deliveries (id, task_id, started_at, pending, data)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET pending=excluded.pending, data=excluded.data`,
    )
    .run(
      delivery.id,
      taskId,
      delivery.startedAt,
      Number(delivery.status === 'pending'),
      JSON.stringify(delivery),
    );
}

function launch(task: StoredTask, delivery: ScheduleDelivery, signal: AbortSignal) {
  active.add(task.id);
  void (async () => {
    try {
      const target = task.target;
      const session =
        delivery.session ??
        (target.kind === 'existing'
          ? scheduledChat(target.sessionId)
          : target.kind === 'reused' && task.session
            ? scheduledChat(task.session.sessionId)
            : createScheduledChat(
                target.projectId,
                target.kind === 'new'
                  ? `${task.title} · ${new Date(delivery.startedAt).toLocaleString(getLocale(), { hour12: false })}`
                  : task.title,
              ));
      delivery.session = session;
      database().transaction(() => {
        if (target.kind !== 'new') writeTask({ ...task, session });
        writeDelivery(task.id, delivery);
      })();
      publish();
      delivery.reply = await sendScheduledMessage(
        session.sessionId,
        {
          title: task.title,
          prompt: task.prompt,
          manual: delivery.source === 'manual',
          permission: task.permission ?? null,
        },
        signal,
        () => {
          if (signal.aborted) return;
          delivery.status = 'delivered';
          delivery.deliveredAt = new Date().toISOString();
          writeDelivery(task.id, delivery);
          publish();
        },
      );
      writeDelivery(task.id, delivery);
      if (delivery.status === 'pending') throw new Error(i18nT('schedule.session_did_not_receive'));
    } catch (error) {
      if (!signal.aborted && delivery.status === 'pending') {
        delivery.status = 'failed';
        delivery.error = errorMessage(error);
        writeDelivery(task.id, delivery);
        hostPorts().notifier.notifyScheduleFailed(task.id, task.title, delivery.error);
      }
    } finally {
      active.delete(task.id);
      if (!signal.aborted) publish();
    }
  })().catch((error: unknown) =>
    console.error(i18nT('schedule.automation_task_record_writing'), error),
  );
}

function dispatch(
  task: StoredTask,
  now: Date,
  source: ScheduleDelivery['source'],
  signal: AbortSignal,
) {
  const rule = source === 'scheduled' ? scheduleRule(task.timing) : null;
  const scheduledAt = rule ? occurrenceTime(rule.previous(now, true)) : now.toISOString();
  const updated = rule ? { ...task, nextAt: occurrenceTime(rule.next(now)) } : task;
  const delivery: ScheduleDelivery = {
    id: randomUUID(),
    scheduledAt: scheduledAt ?? task.nextAt ?? now.toISOString(),
    startedAt: now.toISOString(),
    deliveredAt: null,
    status: 'pending',
    source,
    session: null,
    error: null,
    reply: null,
  };
  database().transaction(() => {
    writeTask(updated);
    writeDelivery(task.id, delivery);
    database()
      .prepare(
        `DELETE FROM schedule_deliveries WHERE task_id = ? AND id IN (
      SELECT id FROM schedule_deliveries WHERE task_id = ? ORDER BY started_at DESC LIMIT -1 OFFSET 100
    )`,
      )
      .run(task.id, task.id);
  })();
  launch(updated, delivery, signal);
  publish();
}

export function runSchedule(id: string) {
  if (!scheduler) throw new Error(i18nT('schedule.the_automated_task_scheduler'));
  const task = editableTask(id);
  const now = new Date();
  if (now.getTime() < nextAllowed(taskView(task).lastDelivery))
    throw new Error(i18nT('schedule.there_should_be_at'));
  dispatch(task, now, 'manual', scheduler.signal);
}

export function startSchedules() {
  const controller = new AbortController();
  scheduler = controller;
  const tick = () => {
    try {
      const pending = database()
        .prepare('SELECT task_id, data FROM schedule_deliveries WHERE pending = 1')
        .all() as DeliveryRow[];
      for (const row of pending)
        if (!active.has(row.task_id))
          launch(
            readTask(row.task_id),
            JSON.parse(row.data) as ScheduleDelivery,
            controller.signal,
          );
      const now = new Date();
      const due = database()
        .prepare('SELECT data FROM schedule_tasks WHERE next_at <= ? ORDER BY next_at')
        .all(now.toISOString()) as JsonRow[];
      for (const { data } of due) {
        const task = JSON.parse(data) as StoredTask;
        const view = taskView(task);
        if (!view.running && now.getTime() >= nextAllowed(view.lastDelivery))
          dispatch(task, now, 'scheduled', controller.signal);
      }
    } catch (error) {
      console.error(i18nT('schedule.automated_task_scheduling_failed'), error);
    }
  };
  const timer = setInterval(tick, 1_000);
  return () => {
    clearInterval(timer);
    controller.abort();
    scheduler = undefined;
  };
}
