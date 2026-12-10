import { z } from 'zod';
import type { CommandDomain } from '../../../../core/capabilities/commands';
import { tool } from '../../../../core/capabilities/domain-tools';
import { scheduledChat } from '../../../chat';
import { scheduleEditSchema, scheduleFieldsSchema, scheduleTargetSchema } from '../../contract';
import {
  createSchedule,
  editSchedule,
  getSchedule,
  listSchedules,
  removeSchedule,
} from '../service';
import skill from './skill/SKILL.md?raw';

const createInput = scheduleFieldsSchema.extend({ target: scheduleTargetSchema.optional() });
const taskId = z.object({ id: z.uuid() });

export const scheduleDomain = {
  name: 'schedule',
  description:
    'Create and manage recurring and one-time automations that send prompts to chat sessions.',
  skill: { name: 'schedule', files: [{ path: 'SKILL.md', content: skill }] },
  commands: {
    schedule_list: tool(
      'read',
      'List automations and get the current time and system time zone.',
      z.object({}),
      (_, sessionId) => {
        if (sessionId) scheduledChat(sessionId);
        return {
          now: new Date().toISOString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          tasks: listSchedules(),
        };
      },
    ),
    schedule_view: tool(
      'read',
      'View an automation and its most recent delivery by id.',
      taskId,
      ({ id }, sessionId) => {
        if (sessionId) scheduledChat(sessionId);
        return getSchedule(id);
      },
    ),
    schedule_create: tool(
      'write',
      'Create an automation. If target is omitted, deliver to the current chat.',
      createInput,
      ({ target, ...fields }, sessionId) => {
        const chat = sessionId ? scheduledChat(sessionId) : null;
        if (!target && !chat) throw new Error('Select a delivery target.');
        return createSchedule({
          ...fields,
          target: target ?? { kind: 'existing', sessionId: chat!.sessionId },
        });
      },
    ),
    schedule_edit: tool(
      'write',
      'Update an automation. Pass its revision and only the fields to change. Set enabled to pause or resume.',
      scheduleEditSchema,
      (input, sessionId) => {
        if (sessionId) scheduledChat(sessionId);
        return editSchedule(input);
      },
    ),
    schedule_remove: tool('write', 'Delete an automation by id.', taskId, ({ id }, sessionId) => {
      if (sessionId) scheduledChat(sessionId);
      removeSchedule(id);
      return { id };
    }),
  },
} satisfies CommandDomain;
