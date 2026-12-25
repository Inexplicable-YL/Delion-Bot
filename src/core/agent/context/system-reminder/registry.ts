import { wrapSystemReminderBlocks } from './blocks';
import { reportProvider } from './diagnostics';
import type {
  ReminderFramework,
  SystemReminderInput,
  SystemReminderPriority,
  SystemReminderProvider,
} from './types';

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

export class SystemReminderRegistry<Input = SystemReminderInput> {
  constructor(readonly providers: readonly SystemReminderProvider<Input>[] = []) {
    const names = new Map<string, Set<ReminderFramework | undefined>>();
    for (const provider of providers) {
      const scopes = names.get(provider.name) ?? new Set();
      if (
        scopes.has(undefined) ||
        scopes.has(provider.framework) ||
        (!provider.framework && scopes.size)
      )
        throw new Error(`Duplicate system reminder provider: ${provider.name}`);
      scopes.add(provider.framework);
      names.set(provider.name, scopes);
    }
  }

  append(provider: SystemReminderProvider<Input>) {
    return new SystemReminderRegistry<Input>([...this.providers, provider]);
  }

  appendCritical(name: string, build: SystemReminderProvider<Input>['build']) {
    return this.append({ name, priority: 'critical', build });
  }

  appendFor(framework: ReminderFramework, provider: SystemReminderProvider<Input>) {
    return this.append({ ...provider, framework });
  }

  resolve(framework?: ReminderFramework) {
    const defaults = this.providers.filter((provider) => !provider.framework);
    const scoped = framework
      ? this.providers.filter((provider) => provider.framework === framework)
      : [];
    return [...defaults, ...scoped].sort(
      (a, b) => Number(b.priority === 'critical') - Number(a.priority === 'critical'),
    );
  }

  resolveCritical(framework?: ReminderFramework) {
    return this.resolve(framework).filter((provider) => provider.priority === 'critical');
  }

  renderDetailed(input: Input, framework?: ReminderFramework): SystemReminderRender {
    const blocks: string[] = [];
    const rendered: SystemReminderRenderedProvider[] = [];
    const skipped: string[] = [];
    for (const provider of this.resolve(framework)) {
      const priority = provider.priority ?? 'normal';
      const started = performance.now();
      const content = provider.build(input)?.trim();
      reportProvider(
        provider.name,
        started,
        content ? 'rendered' : 'empty',
        Buffer.byteLength(content ?? ''),
      );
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

  render(input: Input, framework?: ReminderFramework) {
    return this.renderDetailed(input, framework).content;
  }
}
