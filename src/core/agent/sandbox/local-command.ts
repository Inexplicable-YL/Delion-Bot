import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { hostPorts, approvalErrorCode } from '../../ports';
import { helperSession } from '../../remote/helper';
import type { SessionRow } from '../session/store';
import { executeCommand, localBash, type TaskOutcome, type TaskParent } from '../tasks';
import { clampTimeout } from '../timeout';
import { deniedMessage } from './approve-tool';
import { CommandOutput } from './command-output';
import { loadPi } from '../pi';
import {
  confine,
  escalationTarget,
  isDeniedOutput,
  SANDBOX_UNAVAILABLE,
  SandboxEscalationError,
  type ConfinedCommand,
} from './confine';
import { ownerRow, resolvePolicy, type SandboxMode } from './mode';

const commandResult = (value: object, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  details: undefined,
  ...(isError ? { isError: true } : {}),
});

const escalationHint = (mode: SandboxMode) =>
  mode === 'danger-full-access'
    ? ''
    : `[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]`;

const windowsEnvironment = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'LANG',
  'USERNAME',
  'USERDOMAIN',
];

const posixEnvironment = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ'];

const remoteDenials = ['read-only file system', 'permission denied'];

function sandboxEnvironment(): NodeJS.ProcessEnv {
  const source = new Map(
    Object.entries(process.env).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const environment: NodeJS.ProcessEnv = {};
  for (const name of process.platform === 'win32' ? windowsEnvironment : posixEnvironment) {
    const value = source.get(name.toLowerCase());
    if (value !== undefined) environment[name] = value;
  }
  environment.TERM = 'dumb';
  return environment;
}

function shellCommand(command: string): string[] {
  if (process.platform === 'win32') return ['cmd.exe', '/d', '/s', '/c', command];
  return [existsSync('/bin/bash') ? '/bin/bash' : 'bash', '-c', command];
}

function spawnConfined(
  command: ConfinedCommand,
  options: {
    cwd: string;
    signal: AbortSignal;
    onData: (chunk: Buffer) => void;
    onStart?: () => void;
  },
): Promise<TaskOutcome> {
  return new Promise((resolve) => {
    const verbatim =
      process.platform === 'win32' &&
      ['cmd', 'cmd.exe'].includes(command.argv[0]!.split(/[\\/]/).at(-1)!.toLowerCase());
    const args = verbatim
      ? [...command.argv.slice(1, -1), `"${command.argv.at(-1)!}"`]
      : command.argv.slice(1);
    const child = spawn(command.argv[0]!, args, {
      cwd: options.cwd,
      env: sandboxEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(verbatim && { windowsVerbatimArguments: true }),
    });
    let watched = '';
    const append = (chunk: Buffer) => {
      options.onData(chunk);
      watched = (watched + chunk.toString('utf8')).slice(-4096);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    const abort = () => child.kill('SIGKILL');
    options.signal.addEventListener('abort', abort, { once: true });
    const settle = (outcome: TaskOutcome) => {
      options.signal.removeEventListener('abort', abort);
      resolve(outcome);
    };
    child.on('error', (error) => {
      settle({ status: 'failed', error: error.message });
    });
    child.on('close', (code) => {
      if (options.signal.aborted) {
        settle({ status: 'stopped' });
        return;
      }
      const denied = code !== 0 && isDeniedOutput(watched, command.denialSignatures);
      settle({
        status: code === 0 ? 'completed' : 'failed',
        exitCode: code,
        ...(denied && { errorCode: 'SANDBOX_DENIED' }),
      });
    });
    options.onStart?.();
  });
}

export function sandboxCommandTool(
  meta: SessionRow,
  taskParent?: TaskParent,
): ToolDefinition | null {
  const policy = resolvePolicy(meta);
  if (policy.directories.length === 0) return null;
  const session = ownerRow(meta).id;
  const remote = policy.directories[0]?.remote;
  return {
    name: 'sandbox_command',
    label: 'Sandbox command',
    description:
      'Run a shell command in the session working directory under the current file sandbox. Writes outside the permitted roots are denied by the operating system; retry once with sandbox_permissions plus a justification when a wider mode is genuinely required. Output goes to stdout. Deadline expiry moves a running command to the background only when a controller and job capacity are available; otherwise it stops the command. Read errorCode and backgroundUnavailable before retrying.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        timeout: {
          type: 'number',
          exclusiveMinimum: 0,
          description:
            'Execution wait in seconds, excluding user approval; default 120, capped at 600. At expiry a running command moves to the background if job capacity and a controller are available; otherwise it is stopped. When capacity is full, collect or stop an existing task before retrying.',
        },
        ...(taskParent && {
          background: {
            type: 'boolean',
            description:
              'Run a command in the background without an execution deadline and return its task ID.',
          },
        }),
        sandbox_permissions: {
          type: 'string',
          enum: ['workspace-write', 'danger-full-access'],
          description:
            'The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.',
        },
        justification: {
          type: 'string',
          description:
            'One sentence explaining why the exact command needs the wider sandbox mode. Required with sandbox_permissions.',
        },
      },
      required: ['command'],
    } as unknown as ToolDefinition['parameters'],
    async execute(
      _id,
      {
        command,
        timeout,
        background = false,
        sandbox_permissions,
        justification,
      }: {
        command: string;
        timeout?: number;
        background?: boolean;
        sandbox_permissions?: string;
        justification?: string;
      },
      signal,
      _onUpdate,
      _context,
    ) {
      const cancellation = signal ?? new AbortController().signal;
      const timeoutMs = clampTimeout(timeout, 120, 600) * 1000;
      if (cancellation.aborted || command.includes('\0'))
        return commandResult({ error: 'The command is invalid or was cancelled.' }, true);
      if (background && !taskParent)
        return commandResult(
          { error: 'Background execution requires a command runner and a task controller.' },
          true,
        );
      let wider: SandboxMode | undefined;
      try {
        wider = escalationTarget(policy.sandbox, sandbox_permissions, justification);
      } catch (error) {
        if (error instanceof SandboxEscalationError)
          return commandResult({ error: error.message, errorCode: error.code }, true);
        throw error;
      }
      const effective = wider ?? policy.sandbox;
      if (wider !== undefined) {
        const approval = await hostPorts().desktop.approve?.({
          kind: 'command',
          session,
          command,
          sandbox: policy.sandbox,
          escalation: { mode: wider, justification: justification! },
          signal: cancellation,
        });
        if (!approval)
          return commandResult(
            {
              error: `sandbox 升级到 "${wider}" 需要审批，但当前没有可用的审批通道`,
              errorCode: 'SANDBOX_ESCALATION_UNAVAILABLE',
            },
            true,
          );
        if (!approval.approved || cancellation.aborted)
          return commandResult(
            {
              error: deniedMessage(`sandbox 升级到 "${wider}" 未获批准`, approval),
              errorCode: cancellation.aborted
                ? 'SANDBOX_ESCALATION_CANCELLED'
                : approvalErrorCode(approval) === 'APPROVAL_UNAVAILABLE'
                  ? 'SANDBOX_ESCALATION_UNAVAILABLE'
                  : 'SANDBOX_ESCALATION_REJECTED',
            },
            true,
          );
      } else if (policy.asksForApproval) {
        const approval = await hostPorts().desktop.approve?.({
          kind: 'command',
          session,
          command,
          sandbox: policy.sandbox,
          signal: cancellation,
        });
        if (!approval?.approved || cancellation.aborted)
          return commandResult(
            {
              error: deniedMessage('Command did not run', approval),
              errorCode: cancellation.aborted ? 'APPROVAL_CANCELLED' : approvalErrorCode(approval),
            },
            true,
          );
      }
      const capture = new CommandOutput(session);
      let deniedMode: SandboxMode | undefined;
      const run = async (
        _command: string,
        options: {
          signal: AbortSignal;
          onData: (chunk: Buffer) => void;
          onStart?: () => void;
        },
      ): Promise<TaskOutcome> => {
        const append = (chunk: Buffer) => {
          capture.append(chunk);
          options.onData(chunk);
        };
        if (remote) {
          options.onStart?.();
          const result = await helperSession(remote).confinedCommand(
            command,
            {
              mode: effective,
              cwd: policy.cwd,
              roots: policy.writableRoots,
            },
            options.signal,
          );
          append(Buffer.from(result.output));
          const denied = result.exitCode !== 0 && isDeniedOutput(result.output, remoteDenials);
          if (denied) deniedMode = effective;
          return {
            status: options.signal.aborted
              ? 'stopped'
              : result.exitCode === 0 && !result.error
                ? 'completed'
                : 'failed',
            exitCode: result.exitCode,
            ...(result.error && { error: result.error }),
            ...(denied && { errorCode: 'SANDBOX_DENIED' }),
          };
        }
        if (effective === 'danger-full-access') {
          const bash = process.platform === 'win32' ? hostPorts().paths.bash() : '';
          if (bash && existsSync(bash)) {
            const { createLocalBashOperations } = await loadPi();
            options.onStart?.();
            return localBash(createLocalBashOperations({ shellPath: bash }), policy.cwd)(
              command,
              options,
            );
          }
          return spawnConfined(
            { argv: shellCommand(command), enforcement: 'full', denialSignatures: [] },
            {
              cwd: policy.cwd,
              signal: options.signal,
              onData: append,
              ...(options.onStart && { onStart: options.onStart }),
            },
          );
        }
        let confined: ConfinedCommand;
        try {
          confined = await confine(shellCommand(command), {
            mode: effective,
            cwd: policy.cwd,
            writableRoots: policy.writableRoots,
          });
        } catch (error) {
          return {
            status: 'failed',
            error: error instanceof Error ? error.message : 'The sandbox is unavailable.',
            errorCode:
              error instanceof Error && 'code' in error
                ? String((error as { code: unknown }).code)
                : SANDBOX_UNAVAILABLE,
          };
        }
        try {
          const outcome = await spawnConfined(confined, {
            cwd: policy.cwd,
            signal: options.signal,
            onData: append,
            ...(options.onStart && { onStart: options.onStart }),
          });
          if (outcome.errorCode === 'SANDBOX_DENIED') deniedMode = effective;
          return outcome;
        } finally {
          confined.cleanup?.();
        }
      };
      const result = await executeCommand(
        taskParent,
        command,
        { timeoutMs, background, signal: cancellation },
        run,
      );
      if (result.kind !== 'foreground')
        return commandResult({
          kind: result.kind,
          taskId: result.taskId,
          timeoutMs,
          ...(await capture.result(false)),
        });
      const output = await capture.result(
        result.outcome.status === 'completed' || result.outcome.exitCode != null,
      );
      return commandResult(
        {
          exitCode: result.outcome.exitCode ?? null,
          ...output,
          ...(result.outcome.error && { error: result.outcome.error }),
          ...(result.outcome.timedOut && { timedOut: true, errorCode: 'BASH_TIMEOUT' }),
          ...(result.outcome.errorCode && { errorCode: result.outcome.errorCode }),
          ...(deniedMode && {
            sandbox: `[sandbox: file access denied under ${deniedMode} mode]`,
            ...(escalationHint(deniedMode) && { hint: escalationHint(deniedMode) }),
          }),
          ...(result.outcome.backgroundUnavailable && {
            backgroundUnavailable: result.outcome.backgroundUnavailable,
            retryable: false,
          }),
        },
        result.outcome.status !== 'completed',
      );
    },
  };
}
