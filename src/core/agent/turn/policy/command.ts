import path from 'node:path';
import type { CommandInput } from '../../permissions/command';
import type { SessionPolicy } from '../../sandbox/mode';
import type { Shell } from '../../sandbox/command-names';
import { CommandEvidence } from './command-evidence';
import { scanCommand, type ShellInput } from './command-surface';
import { windowsTarget, systemDestination, type Violation } from './paths';
export function checkNativeCommand(
  policy: SessionPolicy,
  input: CommandInput,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform !== 'win32' || policy.directories[0]?.remote) return;
  const pending: ShellInput[] = [
    { source: input.command, cwd: policy.cwd, shell: input.shell === 'sh' ? 'bash' : input.shell },
  ];
  let denied = false;
  let review = false;
  for (const part of pending) {
    scanCommand(part, {
      script() {},
      task() {},
      command(inner) {
        if (pending.length < 16) pending.push(inner);
        else review = true;
      },
      target(effect) {
        const raw = windowsTarget(effect.path);
        const location = path.win32.resolve(effect.cwd, raw);
        if (systemDestination(location)) denied = true;
        if (/^[\\/]{2}|[%$]/.test(raw)) review = true;
      },
    });
    if (denied)
      return {
        denyKind: 'bypass-immune' as const,
        reason: 'This operation writes to a protected system directory.',
      };
  }
  if (review)
    return { denyKind: 'review' as const, reason: 'The command target requires confirmation.' };
}
const reasons: Record<Violation, string> = {
  state: 'This command targets protected application state.',
  system: 'This operation writes to a protected system directory.',
  root: 'Refusing to remove a home or workspace root.',
  ambiguous: 'A command target could not be resolved safely. Check its links and retry.',
  budget: 'The command is too complex to check in one operation. Split it into smaller commands.',
};
export async function prepareCommand(
  policy: SessionPolicy,
  command: string,
  roots: readonly string[],
  signal: AbortSignal,
  interpreter: Shell | 'sh',
) {
  const input: ShellInput = {
    source: command,
    shell: interpreter === 'sh' ? 'bash' : interpreter,
    cwd: policy.cwd,
  };
  const inspect = (cancel: AbortSignal) => {
    cancel.throwIfAborted();
    return new CommandEvidence(policy, roots, cancel).inspect(input);
  };
  const initial = await inspect(signal);
  const reason = initial.violation
    ? reasons[initial.violation]
    : policy.mode === 'plan' && initial.mutation
      ? 'Plan mode is read-only. Submit the plan before making changes.'
      : undefined;
  return {
    reason,
    review: initial.review,
    async verify(cancel: AbortSignal) {
      if (reason) return reason;
      const current = await inspect(cancel);
      if (current.violation) return reasons[current.violation];
      if (
        initial.fingerprint !== current.fingerprint ||
        initial.review !== current.review ||
        initial.mutation !== current.mutation
      )
        return 'The command inputs or targets changed after review. Inspect the current project and submit the command again.';
    },
  };
}
export async function protectedWrite(
  policy: SessionPolicy,
  source: string,
  roots: string[],
  signal: AbortSignal,
  interpreter: Shell | 'sh' = process.platform === 'win32' ? 'powershell' : 'bash',
) {
  return Boolean((await prepareCommand(policy, source, roots, signal, interpreter)).reason);
}
