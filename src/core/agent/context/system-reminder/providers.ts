import { shortLabel } from '../text-navigation';
import type { SystemReminderPriority, SystemReminderProvider, SystemReminderTask } from './types';

type SectionGroup = {
  name: string;
  sections: readonly string[];
  priority?: SystemReminderPriority;
};

const sectionGroups: readonly SectionGroup[] = [
  { name: 'context-budget', sections: ['context_budget'], priority: 'critical' },
  { name: 'active-goal', sections: ['goal', 'goal_round', 'goal_budget'] },
  { name: 'ask-user-policy', sections: ['question_policy'], priority: 'critical' },
  { name: 'user-context', sections: ['user_background'] },
  { name: 'agent-capabilities', sections: ['loaded_connectors', 'program_storage'] },
  { name: 'workspace-instructions', sections: ['scoped_directory_instructions', 'docs'] },
];

const handledSections = new Set(sectionGroups.flatMap(({ sections }) => sections));

function cleanLabel(label: string | undefined) {
  const value = label?.replace(/\s+/g, ' ').trim();
  return value || undefined;
}

export function normalizeTasks(tasks: readonly SystemReminderTask[]) {
  const unique = new Map<string, SystemReminderTask>();
  for (const task of tasks) {
    const label = cleanLabel(task.label);
    unique.set(`${task.kind}\0${task.id}`, {
      id: task.id,
      kind: task.kind,
      ...(label && { label }),
    });
  }
  return [...unique.values()].sort(
    (left, right) => left.id.localeCompare(right.id) || left.kind.localeCompare(right.kind),
  );
}

function taskSummary({ id, kind, label }: SystemReminderTask) {
  if (!label) return `${id} (${kind})`;
  return `${id} (${kind}: ${shortLabel(label, 120)})`;
}

function renderSections(
  sections: Readonly<Record<string, string | null>> | undefined,
  names: readonly string[],
) {
  if (!sections) return [];
  return names.flatMap((name) => {
    if (!Object.hasOwn(sections, name)) return [];
    const value = sections[name];
    return value === null
      ? [`Removed system prompt section "${name}".`]
      : value
        ? [`Updated system prompt section "${name}":\n\n${value}`]
        : [];
  });
}

function sectionProvider({ name, sections, priority }: SectionGroup): SystemReminderProvider {
  return {
    name,
    ...(priority && { priority }),
    build: (input) => renderSections(input.sections, sections).join('\n\n') || undefined,
  };
}

export const systemReminderProviders: readonly SystemReminderProvider[] = [
  {
    name: 'pending-session',
    priority: 'critical',
    build: ({ pending }) =>
      pending
        ?.map((text) => text.trim())
        .filter(Boolean)
        .join('\n\n'),
  },
  ...sectionGroups.map(sectionProvider),
  {
    name: 'unclassified-context',
    build: ({ sections }) =>
      renderSections(
        sections,
        Object.keys(sections ?? {}).filter((name) => !handledSections.has(name)),
      ).join('\n\n') || undefined,
  },
  {
    name: 'background-tasks',
    build: ({ backgroundTasks, backgroundTaskAge }) => {
      if (!backgroundTasks) return;
      const tasks = normalizeTasks(backgroundTasks);
      if (!tasks.length) return 'No background tasks are currently running.';
      const listed = tasks.map(taskSummary).join(', ');
      if (backgroundTaskAge && backgroundTaskAge > 0)
        return `Background tasks are still running after ${backgroundTaskAge} assistant tool ${
          backgroundTaskAge === 1 ? 'round' : 'rounds'
        } without a task status check: ${listed}. Use task_output to inspect progress or task_list before starting overlapping work. Completion notices arrive automatically.`;
      return `Background tasks still running: ${listed}. Check task_list before starting overlapping work. Completion notices arrive automatically.`;
    },
  },
];
