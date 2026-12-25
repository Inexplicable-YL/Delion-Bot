import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { runtimeContextDetails } from '../runtime-context';
import { reminderLedgerSummary } from '../system-reminder/state';
import { validTodoEnvelope, todoReminderType } from '../system-reminder/todo-history';

type Estimate = (message: AgentMessage) => number;
type CustomMessage = Extract<AgentMessage, { role: 'custom' }>;

const taskDetails = z.object({
  tasks: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      label: z.string().optional(),
    }),
  ),
  idleRounds: z.number().int().nonnegative().optional(),
});

const scriptDetails = z.object({
  paths: z.array(z.string()),
  omitted: z.number().int().nonnegative(),
  full: z.boolean().optional(),
});

const reminderCategories: Readonly<Record<string, string>> = {
  'nisyro-context': 'runtime',
  'nisyro-reminder-todo-state': 'checklist',
  'nisyro-reminder-skill-catalog': 'catalog',
  'nisyro-reminder-ask-user-guidance': 'guidance',
  'nisyro-reminder-media-output': 'guidance',
  'nisyro-reminder-async-audit': 'guidance',
  'nisyro-reminder-skill-evolution': 'guidance',
  'nisyro-reminder-secret-env': 'guidance',
  'nisyro-background-tasks': 'tasks',
  'nisyro-permissions': 'permissions',
  'nisyro-project-instructions': 'project',
  'nisyro-ptc': 'catalog',
  'nisyro-ptc-scripts': 'catalog',
  'nisyro-checkpoint': 'checkpoint',
  'nisyro-hook-context': 'hook',
  'nisyro-hook-follow-up': 'hook',
  'nisyro-goal-round': 'goal',
  'nisyro-task': 'notice',
  'nisyro-question-timeout': 'notice',
  'nisyro-output-budget-retry': 'recovery',
  'nisyro-empty-reply-retry': 'recovery',
  'nisyro-history': 'history',
};

function reminderDetails(message: CustomMessage) {
  if (message.customType === todoReminderType) {
    const marker = validTodoEnvelope(message);
    if (!marker) return { provider: 'todo-state', malformed: true };
    return {
      provider: 'todo-state',
      reason: marker.reason,
      level: marker.level,
      assistantIterations: marker.iterations,
      userMessages: marker.users,
      compact: marker.compact,
      ptc: marker.ptc,
    };
  }
  if (
    message.customType.startsWith('nisyro-reminder-') &&
    Object.hasOwn(reminderCategories, message.customType)
  )
    return { provider: message.customType.slice('nisyro-reminder-'.length) };
  const runtime = runtimeContextDetails(message);
  if (runtime) {
    const sections = Object.entries(runtime.sections)
      .filter(([, value]) => typeof value === 'string' && value.length > 0)
      .map(([name]) => name);
    return {
      provider: 'runtime-context',
      sections: sections.length,
      full: runtime.full,
      ...(runtime.budget && {
        pressure: runtime.budget.pressure,
        window: runtime.budget.window,
        inputLimit: runtime.budget.inputLimit,
        ...(runtime.budget.remaining !== undefined && { remaining: runtime.budget.remaining }),
        ...(runtime.budget.autoCompactAt !== undefined && {
          autoCompactAt: runtime.budget.autoCompactAt,
        }),
      }),
    };
  }
  if (message.customType === 'nisyro-background-tasks') {
    const parsed = taskDetails.safeParse(message.details);
    if (!parsed.success) return { provider: 'background-tasks', malformed: true };
    return {
      provider: 'background-tasks',
      tasks: parsed.data.tasks.length,
      ...(parsed.data.idleRounds !== undefined && { idleRounds: parsed.data.idleRounds }),
    };
  }
  if (message.customType === 'nisyro-ptc-scripts') {
    const parsed = scriptDetails.safeParse(message.details);
    if (!parsed.success) return { provider: 'ptc-scripts', malformed: true };
    return {
      provider: 'ptc-scripts',
      paths: parsed.data.paths.length,
      omitted: parsed.data.omitted,
    };
  }
  if (
    message.customType === 'nisyro-permissions' &&
    typeof message.details === 'object' &&
    message.details !== null
  ) {
    const mode = Reflect.get(message.details, 'mode');
    return {
      provider: 'permissions',
      ...(typeof mode === 'string' && { mode }),
    };
  }
  return { provider: reminderCategories[message.customType] ?? 'other' };
}

function contentBytes(message: CustomMessage) {
  if (typeof message.content === 'string') return Buffer.byteLength(message.content);
  return Buffer.byteLength(JSON.stringify(message.content ?? ''));
}

export function reminderReport(messages: readonly AgentMessage[], estimate: Estimate) {
  const rows = [];
  let turn = 0;
  for (const [position, message] of messages.entries()) {
    if (message.role === 'user') turn++;
    if (message.role !== 'custom') continue;
    const category = reminderCategories[message.customType] ?? 'other';
    if (category === 'other' && message.display !== false) continue;
    rows.push({
      position,
      turn,
      timestamp: message.timestamp,
      type: message.customType,
      category,
      visible: message.display === true,
      tokens: estimate(message),
      bytes: contentBytes(message),
      ...reminderDetails(message),
    });
  }
  const categories: Record<string, number> = {};
  let tokens = 0;
  let bytes = 0;
  let visible = 0;
  let hidden = 0;
  let runtimeUpdates = 0;
  for (const row of rows) {
    categories[row.category] = (categories[row.category] ?? 0) + 1;
    tokens += row.tokens;
    bytes += row.bytes;
    if (row.visible) visible++;
    else hidden++;
    if (row.category === 'runtime') runtimeUpdates++;
  }
  const active = reminderLedgerSummary(messages);
  return {
    rows: rows.reverse(),
    summary: {
      reminderCount: rows.length,
      runtimeUpdates,
      visible,
      hidden,
      reminderTokens: tokens,
      reminderBytes: bytes,
      categories,
      activeTypes: active.activeTypes,
      activeReminders: active.activeReminders,
      activeDuplicates: active.duplicates,
      activeBytes: active.bytes,
    },
  };
}
