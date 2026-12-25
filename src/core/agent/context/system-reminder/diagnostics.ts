import { channel } from 'node:diagnostics_channel';
import type { SystemReminderPriority } from './types';

const diagnostics = channel('nisyro.agent.system-reminder');
const providers = channel('nisyro.agent.system-reminder.provider');

export function reportProvider(provider: string, started: number, reason: string, bytes = 0) {
  if (providers.hasSubscribers)
    providers.publish({ provider, reason, bytes, durationMs: performance.now() - started });
}

export interface SystemReminderDiagnostic {
  rendered: { provider: string; priority: SystemReminderPriority; bytes: number }[];
  skipped: string[];
  bytes: number;
}

export function publishSystemReminderDiagnostic(event: SystemReminderDiagnostic) {
  if (!diagnostics.hasSubscribers) return;
  diagnostics.publish(event);
}
