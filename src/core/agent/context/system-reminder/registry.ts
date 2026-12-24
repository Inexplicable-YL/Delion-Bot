import { wrapSystemReminderBlocks } from './blocks';
import type { SystemReminderInput, SystemReminderPriority, SystemReminderProvider } from './types';

export interface SystemReminderRenderedProvider {
  provider: string;
  priority: SystemReminderPriority;
  bytes: number;
}

export interface SystemReminderRender {
  content: string;
  rendered: SystemReminderRenderedProvider[];
  skipped: string[];
  bytes: number;
}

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

  renderDetailed(input: SystemReminderInput): SystemReminderRender {
    const blocks: string[] = [];
    const rendered: SystemReminderRenderedProvider[] = [];
    const skipped: string[] = [];
    for (const priority of ['critical', 'normal'] as const)
      for (const provider of this.providers) {
        if ((provider.priority ?? 'normal') !== priority) continue;
        const content = provider.build(input)?.trim();
        if (!content) {
          skipped.push(provider.name);
          continue;
        }
        blocks.push(content);
        rendered.push({ provider: provider.name, priority, bytes: Buffer.byteLength(content) });
      }
    const content = wrapSystemReminderBlocks(blocks);
    return { content, rendered, skipped, bytes: Buffer.byteLength(content) };
  }

  render(input: SystemReminderInput) {
    return this.renderDetailed(input).content;
  }
}
