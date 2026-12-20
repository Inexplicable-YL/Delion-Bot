import { t as i18nT } from '../../protocol/i18n';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type ChatCommandView, SESSION_COMMANDS } from '../../protocol/agent';
import { hostPorts } from '../../ports';

const commandName = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[\p{L}\p{N}_-]+$/u, 'core.names_can_only_contain');
const chatCommandInputSchema = z.object({
  id: z.string().uuid().optional(),
  name: commandName,
  prompt: z.string().trim().min(1).max(2000),
});
const chatCommandStoredSchema = z.object({
  id: z.string().uuid(),
  name: commandName,
  prompt: z.string().trim().min(1).max(2000),
});

export function listChatCommands(): ChatCommandView[] {
  const row = hostPorts()
    .database()
    .prepare("SELECT value FROM workspace_settings WHERE key='chat-commands'")
    .get() as { value: string } | undefined;
  if (!row) return [];
  try {
    const parsed = z.array(chatCommandStoredSchema).safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function saveChatCommand(input: unknown): ChatCommandView {
  const command = chatCommandInputSchema.parse(input);
  if (SESSION_COMMANDS.some((item) => item.name === command.name.toLowerCase()))
    throw new Error(
      i18nT('core.is_a_built_in', {
        value0: command.name,
      }),
    );
  const commands = listChatCommands();
  if (commands.some((item) => item.name === command.name && item.id !== command.id))
    throw new Error(i18nT('core.a_command_with_the'));
  let saved: ChatCommandView;
  if (command.id) {
    const index = commands.findIndex((item) => item.id === command.id);
    if (index < 0) throw new Error(i18nT('core.the_command_does_not'));
    saved = { id: command.id, name: command.name, prompt: command.prompt };
    commands[index] = saved;
  } else {
    saved = { id: randomUUID(), name: command.name, prompt: command.prompt };
    commands.push(saved);
  }
  hostPorts()
    .database()
    .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('chat-commands', ?)")
    .run(JSON.stringify(commands));
  return saved;
}

export function deleteChatCommand(id: string): void {
  const commands = listChatCommands().filter((item) => item.id !== id);
  hostPorts()
    .database()
    .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('chat-commands', ?)")
    .run(JSON.stringify(commands));
}
