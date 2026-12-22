import { z } from 'zod';
import {
  hookEvents,
  hookSettingsSchema,
  type HookRule,
} from '../../../core/protocol/hook-preferences';

const command = z.strictObject({
  type: z.literal('command'),
  command: z.string(),
  commandWindows: z.string().optional(),
  command_windows: z.string().optional(),
  shell: z.enum(['bash', 'powershell']).optional(),
  args: z.array(z.string()).optional(),
  timeout: z.number().default(5),
  condition: z.string().optional(),
});
const groups = z.array(
  z.strictObject({ matcher: z.string().default(''), hooks: z.array(command) }),
);
const document = z.strictObject({
  hooks: z.partialRecord(z.enum(hookEvents), groups),
  description: z.string().optional(),
});

export function importHookRules(text: string, windows: boolean): HookRule[] {
  const data: unknown = JSON.parse(text);
  const native = hookSettingsSchema.safeParse(data);
  if (native.success)
    return native.data.rules.map((rule) => ({ ...rule, id: crypto.randomUUID(), enabled: false }));
  const { hooks } = document.parse(data);
  const rules: HookRule[] = [];
  for (const event of hookEvents) {
    for (const group of hooks[event] ?? []) {
      for (const handler of group.hooks) {
        const value = windows
          ? (handler.commandWindows ?? handler.command_windows ?? handler.command)
          : handler.command;
        const condition = handler.condition?.match(/^([\w-]+)\((.*)\)$/);
        if (handler.condition && !condition) throw new Error('HOOK_CONDITION');
        const matcher = condition?.[1] ?? group.matcher;
        if (
          !/^[\w.*| -]*$/.test(group.matcher) ||
          (condition &&
            group.matcher &&
            group.matcher !== '*' &&
            !group.matcher.toLowerCase().split('|').includes(matcher.toLowerCase()))
        )
          throw new Error('HOOK_MATCHER');
        rules.push({
          id: crypto.randomUUID(),
          enabled: false,
          event,
          action: 'command',
          scope: 'global',
          directory: '',
          name: `${event} ${rules.length + 1}`,
          matcher,
          condition: condition?.[2] ?? '',
          shell: handler.args ? 'exec' : (handler.shell ?? 'native'),
          args: handler.args ?? [],
          timeout: handler.timeout,
          onError: 'skip',
          value,
        });
      }
    }
  }
  return hookSettingsSchema.parse({ enabled: false, rules }).rules;
}
