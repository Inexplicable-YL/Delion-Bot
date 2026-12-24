import { publishSystemReminderDiagnostic } from './diagnostics';
import { SystemReminderRegistry } from './registry';
import { systemReminderProviders } from './providers';
import type { SystemReminderInput } from './types';

export class SystemReminderService {
  constructor(private readonly registry: SystemReminderRegistry) {}

  buildDetailed(input: SystemReminderInput) {
    const result = this.registry.renderDetailed(input);
    publishSystemReminderDiagnostic({
      rendered: result.rendered,
      skipped: result.skipped,
      bytes: result.bytes,
    });
    return result;
  }

  build(input: SystemReminderInput) {
    return this.buildDetailed(input).content;
  }
}

export const systemReminderService = new SystemReminderService(
  new SystemReminderRegistry(systemReminderProviders),
);
