import { catalogBudget, type CatalogModel } from './catalog/definition';
import { commandHelp, pagedCommandHelp } from './catalog/command-help';
import { z } from 'zod';
import { type Command, enabledCommandDomains } from './commands';
import { englishError } from '../errors';
import { effectiveDisabledSkills } from './skills';

export function availableCommands() {
  return new Map(
    enabledCommandDomains(effectiveDisabledSkills()).flatMap((domain) =>
      Object.entries(domain.commands),
    ),
  );
}

export async function executeDomainCommand(
  name: string,
  input: unknown,
  allowed?: (command: Command) => boolean,
  sessionId?: string,
  model?: CatalogModel,
) {
  const commands = availableCommands();
  if (name === 'help') {
    if (pagedCommandHelp(input)) {
      const enabled = new Map([...commands].filter(([, command]) => !allowed || allowed(command)));
      return commandHelp(
        enabledCommandDomains(effectiveDisabledSkills()),
        enabled,
        input,
        catalogBudget(model),
      );
    }
    const selected =
      typeof input === 'object' && input !== null && 'command' in input
        ? String(input.command)
        : '';
    return [...commands]
      .filter(
        ([name, command]) => (!allowed || allowed(command)) && (!selected || name === selected),
      )
      .map(([name, command]) => ({
        name,
        description: command.description,
        parameters: z.toJSONSchema(command.schema, { io: 'input' }),
      }));
  }
  const command = commands.get(name);
  if (!command || (allowed && !allowed(command)))
    throw new Error(`Command not found or its skill is disabled: ${name}. Use delion help.`);
  try {
    return await command.execute(input, sessionId);
  } catch (error) {
    throw englishError(error);
  }
}
