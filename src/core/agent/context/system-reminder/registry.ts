import { wrapSystemReminderBlocks } from './blocks';
import type { SystemReminderInput, SystemReminderProvider } from './types';

export class SystemReminderRegistry {
  constructor(readonly providers: readonly SystemReminderProvider[] = []) {
    const names = new Set<string>();
    for (const provider of providers) {
      if (names.has(provider.name))
        throw new Error(`Duplicate system reminder provider: ${provider.name}`);
      names.add(provider.name);
    }
  }

  append(provider: SystemReminderProvider) {
    return new SystemReminderRegistry([...this.providers, provider]);
  }

  appendCritical(name: string, build: SystemReminderProvider['build']) {
    return this.append({ name, priority: 'critical', build });
  }

  render(input: SystemReminderInput) {
    const blocks: string[] = [];
    for (const priority of ['critical', 'normal'] as const)
      for (const provider of this.providers) {
        if ((provider.priority ?? 'normal') !== priority) continue;
        const content = provider.build(input)?.trim();
        if (content) blocks.push(content);
      }
    return wrapSystemReminderBlocks(blocks);
  }
}
