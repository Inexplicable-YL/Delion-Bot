import { findSessionCommand, type SessionCommandArgument } from '../../../../core/protocol/agent';
import { t as i18nT } from '../../../../core/protocol/i18n';

export type InlineHint = { text: string; completable: boolean };

export function commandArgumentHint(text: string): InlineHint | null {
  const match = /^\s*\/(\S+)[^\S\r\n]+(\S*)$/.exec(text);
  if (!match) return null;
  const command = findSessionCommand(match[1]!);
  if (!command || !('argument' in command)) return null;
  const { choices = [], placeholder, optional }: SessionCommandArgument = command.argument;
  const typed = match[2]!;
  if (!typed) {
    const usage = [
      ...choices.map(({ label }) => i18nT(label)),
      ...(placeholder ? [`<${i18nT(placeholder)}>`] : []),
    ].join('|');
    return { text: optional ? `[${usage}]` : usage, completable: false };
  }
  const completion = choices
    .flatMap(({ label, value }) => [i18nT(label), value])
    .find((choice) => choice.startsWith(typed) && choice !== typed);
  return completion ? { text: completion.slice(typed.length), completable: true } : null;
}
