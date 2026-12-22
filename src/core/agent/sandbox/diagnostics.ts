import type { SandboxMode } from './mode';
import { isDeniedOutput, SANDBOX_UNAVAILABLE } from './confine';

const remoteDenials = ['read-only file system', 'permission denied', 'operation not permitted'];
const networkErrors =
  /(?:permission denied \((?:publickey|password|keyboard-interactive)|authentication failed|could not read from remote repository|denied: requested access to the resource|(?:http|status)\S*\s+(?:401|403)\b)/i;
const filesystemError =
  /\b(?:EROFS|EACCES|EPERM)\b.*(?:open|mkdir|rename|unlink|write|copyfile|rmdir|chmod|access|stat|scandir|symlink|utime|truncate)\b/i;
const unavailable = /^(?:bwrap:|sandbox-exec:|nisyro-sandbox:)/m;

export function sandboxFailure(
  exitCode: number | null,
  diagnostic: string,
  signatures: readonly string[] = remoteDenials,
) {
  if (exitCode === null || exitCode === 0 || !signatures.length) return;
  if (exitCode === 127 && /^nisyro-sandbox:/m.test(diagnostic)) return SANDBOX_UNAVAILABLE;
  if (
    unavailable.test(diagnostic) &&
    /(?:namespace|sandbox_init|creating new namespace|invalid profile|bind mount)/i.test(diagnostic)
  )
    return SANDBOX_UNAVAILABLE;
  if (networkErrors.test(diagnostic)) return;
  if (filesystemError.test(diagnostic) || isDeniedOutput(diagnostic, signatures))
    return 'SANDBOX_DENIED';
}

export function sandboxAdvice(
  code: string | undefined,
  mode: SandboxMode,
  remote: boolean,
  target?: string,
) {
  if (mode === 'danger-full-access') return {};
  if (code === SANDBOX_UNAVAILABLE)
    return {
      retryable: false,
      hint: remote
        ? 'The remote sandbox could not start. Use scoped file tools where possible and report the missing remote sandbox to the user.'
        : 'The local sandbox could not start. Use scoped tools for files. Report the launcher error instead of repeating the same command.',
    };
  if (code !== 'SANDBOX_DENIED') return {};
  if (mode === 'read-only')
    return {
      sandbox: '[sandbox: file access denied under read-only mode]',
      retryable: false,
      hint: 'Continue inspecting the workspace with read, ls, find or grep. Submit the plan before requesting changes.',
    };
  const alternative = target
    ? 'The command did not start. Write under a listed writable root or use the scoped write tool for an approved external file.'
    : 'The process may have made partial changes. Check its output first. Prefer a writable root or a scoped file tool.';
  return {
    sandbox: '[sandbox: file access denied under workspace-write mode]',
    ...(target && { target }),
    hint:
      alternative +
      ' If wider access is essential, retry this exact command once with sandbox_permissions set to danger-full-access and a justification. This asks the user. A wider sandbox cannot change account permissions.',
  };
}
