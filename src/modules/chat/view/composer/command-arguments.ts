import { SESSION_COMMANDS, type SessionCommandArgument } from '../../../../core/protocol/agent';

export type InlineHint = { text: string; completable: boolean };

export function formatCommandArgument({
  choices = [],
  placeholder,
  optional,
}: SessionCommandArgument) {
  const usage = [...choices, ...(placeholder ? [`<${placeholder}>`] : [])].join('|');
  return optional ? `[${usage}]` : usage;
}

export function commandArgumentHint(text: string): InlineHint | null {
  const match = /^\/(\S+) +(\S*)$/.exec(text);
  const command = SESSION_COMMANDS.find(({ name }) => name === match?.[1]);
  if (!match || !command || !('argument' in command)) return null;
  const argument: SessionCommandArgument = command.argument;
  const typed = match[2]!;
  if (!typed) return { text: formatCommandArgument(argument), completable: false };
  const choice = argument.choices?.find((value) => value.startsWith(typed) && value !== typed);
  return choice ? { text: choice.slice(typed.length), completable: true } : null;
}
