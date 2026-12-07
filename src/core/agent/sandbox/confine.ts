import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostPorts } from '../../ports';
import type { SandboxMode } from './mode';

export type SandboxEnforcement = 'full' | 'partial';

export interface SandboxPolicy {
  mode: Exclude<SandboxMode, 'danger-full-access'>;
  cwd: string;
  writableRoots: readonly string[];
}

export interface ConfinedCommand {
  argv: string[];
  enforcement: SandboxEnforcement;
  denialSignatures: readonly string[];
  cleanup?: () => void;
}

export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE';

export class SandboxUnavailableError extends Error {
  readonly code = SANDBOX_UNAVAILABLE;

  constructor(message: string) {
    super(message);
    this.name = 'SandboxUnavailableError';
  }
}

export const SANDBOX_PREPARATION_FAILED = 'SANDBOX_PREPARATION_FAILED';

export class SandboxPreparationError extends Error {
  readonly code = SANDBOX_PREPARATION_FAILED;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SandboxPreparationError';
  }
}

export const SANDBOX_ESCALATION_ERROR_CODES = [
  'SANDBOX_ESCALATION_INVALID_ARGUMENT',
  'SANDBOX_ESCALATION_UNAVAILABLE',
  'SANDBOX_ESCALATION_REJECTED',
  'SANDBOX_ESCALATION_CANCELLED',
] as const;

export type SandboxEscalationErrorCode = (typeof SANDBOX_ESCALATION_ERROR_CODES)[number];

export class SandboxEscalationError extends Error {
  readonly code: SandboxEscalationErrorCode;

  constructor(message: string, code: SandboxEscalationErrorCode) {
    super(message);
    this.name = 'SandboxEscalationError';
    this.code = code;
  }
}

const widerModes: Record<SandboxMode, readonly SandboxMode[]> = {
  'read-only': ['workspace-write', 'danger-full-access'],
  'workspace-write': ['danger-full-access'],
  'danger-full-access': [],
};

export function escalationTarget(
  current: SandboxMode,
  requested?: string,
  justification?: string,
): SandboxMode | undefined {
  if (requested === undefined && justification === undefined) return undefined;
  if (requested === undefined || justification === undefined)
    throw new SandboxEscalationError(
      'sandbox_permissions 与 justification 必须同时提供',
      'SANDBOX_ESCALATION_INVALID_ARGUMENT',
    );
  if (justification.trim() === '')
    throw new SandboxEscalationError(
      'justification 必须是非空的一句话',
      'SANDBOX_ESCALATION_INVALID_ARGUMENT',
    );
  if (!widerModes[current].includes(requested as SandboxMode))
    throw new SandboxEscalationError(
      `sandbox 升级目标 "${requested}" 不比当前 "${current}" 更宽`,
      'SANDBOX_ESCALATION_INVALID_ARGUMENT',
    );
  return requested as SandboxMode;
}

const windowsDenials = ['access is denied', '拒绝访问'];
const macDenials = ['operation not permitted', 'read-only file system'];
const linuxDenials = ['read-only file system', 'permission denied'];

const bwrapCandidates = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'];
let bwrapProbe: string | null | undefined;

export async function confine(
  argv: readonly string[],
  policy: SandboxPolicy,
): Promise<ConfinedCommand> {
  switch (process.platform) {
    case 'win32':
      return confineWindows(argv, policy);
    case 'darwin':
      return confineMacos(argv, policy);
    default:
      return confineLinux(argv, policy);
  }
}

export function isDeniedOutput(output: string, signatures: readonly string[]) {
  const text = output.toLowerCase();
  return signatures.some((signature) => text.includes(signature.toLowerCase()));
}

export function localSandboxHelper() {
  return join(
    hostPorts().paths.bundled('scopedfs'),
    process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs',
  );
}

function confineWindows(argv: readonly string[], policy: SandboxPolicy): ConfinedCommand {
  const helper = localSandboxHelper();
  if (!existsSync(helper)) {
    throw new SandboxUnavailableError(
      'Windows 命令隔离程序不可用。请重新构建 scopedfs，或以完全访问模式运行。',
    );
  }
  const confined = [helper, '--confine', '--mode', policy.mode, '--workspace', policy.cwd];
  if (policy.mode === 'workspace-write') {
    for (const root of policy.writableRoots) confined.push('--root', root);
  }
  confined.push('--', ...argv);
  return {
    argv: confined,
    enforcement: 'partial',
    denialSignatures: windowsDenials,
  };
}

function mbplString(path: string) {
  return `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function confineMacos(argv: readonly string[], policy: SandboxPolicy): ConfinedCommand {
  const launcher = '/usr/bin/sandbox-exec';
  if (!existsSync(launcher)) {
    throw new SandboxUnavailableError(
      'macOS 命令隔离不可用：找不到 sandbox-exec。请以完全访问模式运行。',
    );
  }
  const sinks = '(literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr")';
  if (policy.mode === 'read-only') {
    return {
      argv: [
        launcher,
        '-p',
        `(version 1) (allow default) (deny file-write*) (allow file-write* ${sinks})`,
        '--',
        ...argv,
      ],
      enforcement: 'full',
      denialSignatures: macDenials,
    };
  }
  const temporary = mkdtempSync(join(tmpdir(), 'delion-command-'));
  const writable = [...policy.writableRoots, temporary]
    .map((root) => `(subpath ${mbplString(root)})`)
    .join(' ');
  return {
    argv: [
      launcher,
      '-p',
      `(version 1) (allow default) (deny file-write*) (allow file-write* ${sinks} ${writable})`,
      '--',
      ...argv,
    ],
    enforcement: 'full',
    denialSignatures: macDenials,
    cleanup: () => rmSync(temporary, { recursive: true, force: true }),
  };
}

function confineLinux(argv: readonly string[], policy: SandboxPolicy): ConfinedCommand {
  const launcher = resolveBwrap();
  if (!launcher) {
    throw new SandboxUnavailableError(
      'Linux 命令隔离不可用：需要 bubblewrap 与可用的非特权用户命名空间。请安装 bwrap 或以完全访问模式运行。',
    );
  }
  const confined = [
    launcher,
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--unshare-pid',
    '--die-with-parent',
    '--chdir',
    policy.cwd,
  ];
  if (policy.mode === 'workspace-write') {
    confined.push('--tmpfs', '/tmp');
    for (const root of policy.writableRoots) confined.push('--bind', root, root);
  }
  confined.push('--', ...argv);
  return {
    argv: confined,
    enforcement: 'full',
    denialSignatures: linuxDenials,
  };
}

function resolveBwrap(): string | null {
  if (bwrapProbe !== undefined) return bwrapProbe;
  bwrapProbe = null;
  for (const candidate of bwrapCandidates) {
    if (!existsSync(candidate)) continue;
    const probe = spawnSync(
      candidate,
      [
        '--ro-bind',
        '/',
        '/',
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--unshare-pid',
        '--die-with-parent',
        '--',
        '/bin/true',
      ],
      { timeout: 5000, stdio: 'ignore' },
    );
    if (probe.status === 0) {
      bwrapProbe = candidate;
      break;
    }
  }
  return bwrapProbe;
}
