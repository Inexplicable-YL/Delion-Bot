import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { TaskNoticeDetails } from '../../protocol/agent';
import { markTaskNotified, type TaskNotice } from '../tasks/tasks';
import { markTaskNoticeDelivered, pendingTaskNotices } from '../tasks/task-history';
import { TASK_NOTICE } from '../tools/execution-facts';
import type { Live, Run } from './live';

export const noticeMessage = (notice: TaskNotice) => ({
  customType: TASK_NOTICE,
  content: notice.text,
  display: true,
  details: notice.details,
});

export function undeliveredNotices(run: Run): TaskNotice[] {
  return run.notices.filter((notice) => !notice.collected);
}

function recordedNotice(record: SessionEntry | undefined | null) {
  if (record?.type === 'custom_message' && record.customType === TASK_NOTICE)
    return record.details as TaskNoticeDetails | undefined;
}

function acknowledgeNotice(id: string, details: TaskNoticeDetails) {
  markTaskNoticeDelivered(id, details);
  markTaskNotified(id, details);
}

export function receiveTaskNotice(id: string, entry: Live, details: TaskNoticeDetails) {
  const run = entry.run;
  if (run) {
    run.receivedTask = true;
    run.notices = run.notices.filter(
      ({ details: queued }) =>
        queued.noticeId !== details.noticeId || queued.taskId !== details.taskId,
    );
  }
  const manager = entry.session.sessionManager;
  const confirm = () => {
    const recorded = recordedNotice(manager.getLeafEntry());
    if (recorded && recorded.taskId === details.taskId && recorded.noticeId === details.noticeId) {
      acknowledgeNotice(id, details);
      return true;
    }
    return false;
  };
  if (!confirm()) queueMicrotask(confirm);
}

export function unrecordedTaskNotices(id: string, entry: Live) {
  const pending = new Map(pendingTaskNotices(id).map((notice) => [notice.details.taskId, notice]));
  if (!pending.size) return [];
  const branch = entry.session.sessionManager.getBranch();
  for (let index = branch.length - 1; index >= 0 && pending.size; index--) {
    const details = recordedNotice(branch[index]);
    if (!details) continue;
    const notice = pending.get(details.taskId);
    if (!notice || notice.details.noticeId !== details.noticeId) continue;
    acknowledgeNotice(id, notice.details);
    pending.delete(details.taskId);
  }
  return [...pending.values()];
}
