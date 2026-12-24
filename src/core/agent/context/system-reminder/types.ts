export type SystemReminderPriority = 'critical' | 'normal';

export interface SystemReminderTask {
  id: string;
  kind: 'bash' | 'subagent';
  label?: string;
}

export interface SystemReminderInput {
  sections?: Readonly<Record<string, string | null>>;
  backgroundTasks?: readonly SystemReminderTask[];
  backgroundTaskAge?: number;
}

export interface SystemReminderProvider {
  name: string;
  priority?: SystemReminderPriority;
  build(input: SystemReminderInput): string | undefined;
}
