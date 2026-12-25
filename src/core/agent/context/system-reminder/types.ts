export type SystemReminderPriority = 'critical' | 'normal';

export interface SystemReminderTask {
  id: string;
  kind: 'bash' | 'subagent';
  label?: string;
}

export interface SystemReminderInput {
  pending?: readonly string[];
  sections?: Readonly<Record<string, string | null>>;
  backgroundTasks?: readonly SystemReminderTask[];
  backgroundTaskAge?: number;
}

export type ReminderFramework = 'main' | 'subagent' | 'sidechat' | 'reviewer';

export interface SystemReminderProvider<Input = SystemReminderInput> {
  name: string;
  priority?: SystemReminderPriority;
  framework?: ReminderFramework;
  intervals?: readonly number[];
  cooldownMs?: number;
  build(input: Input): string | undefined;
}
