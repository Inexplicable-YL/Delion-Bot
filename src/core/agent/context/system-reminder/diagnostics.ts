import { channel } from 'node:diagnostics_channel';
import type { SystemReminderPriority } from './types';

const diagnostics = channel('nisyro.agent.system-reminder');

export interface SystemReminderDiagnostic {
  rendered: { provider: string; priority: SystemReminderPriority; bytes: number }[];
  skipped: string[];
  bytes: number;
}

export function publishSystemReminderDiagnostic(event: SystemReminderDiagnostic) {
  if (!diagnostics.hasSubscribers) return;
  diagnostics.publish(event);
}
