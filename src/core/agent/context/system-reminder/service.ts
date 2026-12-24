import { SystemReminderRegistry } from './registry';
import { systemReminderProviders } from './providers';
import type { SystemReminderInput } from './types';

export class SystemReminderService {
  constructor(private readonly registry: SystemReminderRegistry) {}

  build(input: SystemReminderInput) {
    return this.registry.render(input);
  }
}

export const systemReminderService = new SystemReminderService(
  new SystemReminderRegistry(systemReminderProviders),
);
