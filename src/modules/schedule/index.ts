import { defineModule } from '../../app/module';
import { hostPorts } from '../../core/ports';
import { registerCommandDomain } from '../../core/capabilities/commands';
import { implement } from '../../core/protocol/contract';
import { schedulableChats, scheduledChat } from '../chat';
import { scheduleContract } from './contract';
import { scheduleSchema } from './data/schema';
import { scheduleDomain } from './main/agent';
import {
  clearEndedSchedules,
  createSchedule,
  editSchedule,
  initialOccurrence,
  listSchedules,
  removeSchedule,
  runSchedule,
  scheduleHistory,
  scheduleOccurrences,
  startSchedules,
} from './main/service';

export function hasUpcomingSchedules() {
  return Boolean(
    hostPorts()
      .database()
      .prepare('SELECT 1 FROM schedule_tasks WHERE next_at IS NOT NULL LIMIT 1')
      .get(),
  );
}

export const scheduleModule = defineModule({
  id: 'schedule',
  schema: scheduleSchema,
  ipc: implement(scheduleContract, {
    state: listSchedules,
    sessions: schedulableChats,
    session: scheduledChat,
    history: scheduleHistory,
    create: createSchedule,
    edit: editSchedule,
    remove: removeSchedule,
    clearEnded: clearEndedSchedules,
    run: runSchedule,
    preview: initialOccurrence,
    occurrences: scheduleOccurrences,
  }),
  register: () => registerCommandDomain(scheduleDomain),
  start: startSchedules,
});
