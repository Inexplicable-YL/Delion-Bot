import { z } from 'zod';
import { enabledCommandDomains } from './commands';
import { effectiveDisabledSkills } from './skills';

function availableCommands() {
  return new Map(
    enabledCommandDomains(effectiveDisabledSkills()).flatMap((domain) =>
      Object.entries(domain.commands),
    ),
  );
}

export async function executeDomainCommand(
  name: string,
  input: unknown,
  allowed?: ReadonlySet<string>,
  sessionId?: string,
) {
  const commands = availableCommands();
  if (name === 'help') {
    const selected =
      typeof input === 'object' && input !== null && 'command' in input
        ? String(input.command)
        : '';
    return [...commands]
      .filter(([name]) => (!allowed || allowed.has(name)) && (!selected || name === selected))
      .map(([name, command]) => ({
        name,
        description: command.description,
        parameters: z.toJSONSchema(command.schema, { io: 'input' }),
      }));
  }
  const command = !allowed || allowed.has(name) ? commands.get(name) : undefined;
  if (!command) throw new Error(`命令不存在或所属 Skill 已停用：${name}，请使用 delion help`);
  return command.execute(input, sessionId);
}
