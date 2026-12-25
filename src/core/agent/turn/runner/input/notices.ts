import { channel } from 'node:diagnostics_channel';
import type { TaskNotice } from '../../../tasks/tasks';
import type { TaskNoticeDetails } from '../../../../protocol/agent';
const diagnostics = channel('nisyro.agent.turn.task_notice');
export function noticeIdentity(details: Pick<TaskNoticeDetails, 'taskId' | 'noticeId'>) {
  return JSON.stringify([details.taskId, details.noticeId]);
}
export function distinctNotices(notices: readonly TaskNotice[]) {
  const seen = new Set<string>();
  const result: TaskNotice[] = [];
  for (const notice of notices) {
    if (notice.collected || notice.notified) continue;
    const key = noticeIdentity(notice.details);
    if (seen.has(key)) continue;
    result.push(notice);
    seen.add(key);
  }
  return result;
}
export function enqueueNotice(notices: TaskNotice[], notice: TaskNotice) {
  if (notice.collected || notice.notified) return false;
  const key = noticeIdentity(notice.details);
  if (notices.some((item) => noticeIdentity(item.details) === key)) return false;
  notices.push(notice);
  return true;
}
interface Flight {
  pending: Promise<void>;
  wake: boolean;
  start: number;
  joined: number;
  notice: TaskNotice;
}
interface Dispatch {
  shouldWake: () => boolean;
  current: () => boolean;
}
type Deliver = (notice: TaskNotice, dispatch: Dispatch) => Promise<void>;
export class NoticeDelivery {
  private readonly sessions = new Map<string, Map<string, Flight>>();
  deliver(id: string, notice: TaskNotice, wake: boolean, send: Deliver) {
    if (notice.collected || notice.notified) return Promise.resolve();
    const key = noticeIdentity(notice.details);
    const group = this.sessions.get(id) ?? new Map<string, Flight>();
    const existing = group.get(key);
    if (existing) {
      existing.wake ||= wake;
      existing.joined++;
      return existing.pending;
    }
    const current = () =>
      this.sessions.get(id) === group &&
      group.get(key) === flight &&
      !notice.collected &&
      !notice.notified;
    const shouldWake = () => current() && flight.wake;
    const started = performance.now();
    let failed = false;
    const pending = Promise.resolve()
      .then(async () => {
        if (current()) await send(notice, { current, shouldWake });
      })
      .catch((error: unknown) => {
        failed = true;
        throw error;
      })
      .finally(() => {
        if (group.get(key) === flight) group.delete(key);
        if (!group.size && this.sessions.get(id) === group) this.sessions.delete(id);
        if (diagnostics.hasSubscribers)
          diagnostics.publish({
            sessionId: id,
            wake: flight.wake,
            elapsedMs: Math.round(performance.now() - started),
            joined: flight.joined,
            failed,
            collected: notice.collected === true,
            acknowledged: notice.notified === true,
          });
      });
    const flight: Flight = { pending, wake, joined: 0, start: started, notice };
    group.set(key, flight);
    this.sessions.set(id, group);
    return pending;
  }
  acknowledge(id: string, details: TaskNoticeDetails) {
    const flight = this.sessions.get(id)?.get(noticeIdentity(details));
    if (flight) flight.notice.notified = true;
  }
}
