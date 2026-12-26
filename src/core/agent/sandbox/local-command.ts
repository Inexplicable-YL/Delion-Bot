import { t } from '../../protocol/i18n';
import { commandEnvironment } from '../session/command-environment';
import { prepareCommand } from '../turn/policy/command';
import { stopCommand } from './stop-command';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { approvalErrorCode, hostPorts } from '../../ports';
import { helperSession } from '../../remote/helper';
import { sessionShell, type SessionRow } from '../session/store';
import { resolveCommandShell } from './command-shell';
import { executeCommand, localBash, type TaskOutcome, type TaskParent } from '../tasks/tasks';
import { clampTimeout } from '../tools/timeout';
import { sandboxFailure, sandboxAdvice } from './diagnostics';
import { externalProtectedPaths } from '../permissions/roots';
import { commandPermission } from '../permissions/command';
import { authorize } from '../permissions/review';
import { deniedMessage } from '../permissions/approve-tool';
import { CommandOutput } from './command-output';
import { loadPi } from '../pi';
import { runVcsReads } from './read-vcs';
import {
  confine,
  escalationTarget,
  SANDBOX_UNAVAILABLE,
  SandboxEscalationError,
  type ConfinedCommand,
} from './confine';
import { ownerRow, resolvePolicy, type ExecutionMode, type SandboxMode } from './mode';

const commandResult = (value: object, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  details: {
    ...('errorCode' in value && { errorCode: value.errorCode }),
    ...('full_output_path' in value && { outputPath: value.full_output_path, truncated: true }),
    ...('output_truncated' in value &&
      value.output_truncated === true && { captureIncomplete: true, truncated: true }),
    command: {
      ...('exitCode' in value && value.exitCode != null && { exitCode: value.exitCode }),
      ...('timedOut' in value && value.timedOut === true && { timedOut: true }),
      ...('taskId' in value && { taskId: value.taskId }),
    },
  },
  ...(isError ? { isError: true } : {}),
});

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

const proxyEnvironment = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
];

function sandboxEnvironment(): NodeJS.ProcessEnv {
  const source = new Map(
    Object.entries(process.env).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const environment: NodeJS.ProcessEnv = {};
  for (const name of [
    ...(process.platform === 'win32' ? windowsEnvironment : posixEnvironment),
    ...proxyEnvironment,
  ]) {
    const value = process.platform === 'win32' ? source.get(name.toLowerCase()) : process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  environment.TERM = 'dumb';
  if (process.platform === 'win32') environment.NoDefaultCurrentDirectoryInExePath = '1';
  return environment;
}

function shellCommand(command: string, shell: ReturnType<typeof sessionShell>): string[] {
  if (process.platform === 'win32' && shell === 'powershell')
    return [
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      ),
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      command,
    ];
  if (process.platform !== 'win32' && shell === 'sh') return ['/bin/sh', '-c', command];
  if (process.platform === 'win32') return ['cmd.exe', '/d', '/s', '/c', command];
  return [existsSync('/bin/bash') ? '/bin/bash' : 'bash', '-c', command];
}

function spawnConfined(
  command: ConfinedCommand,
  options: {
    cwd: string;
    signal: AbortSignal;
    onData: (chunk: Buffer) => void;
    onStart?: (processId?: number) => void;
    env: NodeJS.ProcessEnv;
  },
): Promise<TaskOutcome> {
  options.signal.throwIfAborted();
  return new Promise((resolve) => {
    const verbatim =
      process.platform === 'win32' &&
      ['cmd', 'cmd.exe'].includes(command.argv[0]!.split(/[\\/]/).at(-1)!.toLowerCase());
    const args = verbatim
      ? [...command.argv.slice(1, -1), `"${command.argv.at(-1)!}"`]
      : command.argv.slice(1);
    const child = spawn(command.argv[0]!, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
      ...(verbatim && { windowsVerbatimArguments: true }),
    });
    let stderrTail = '';
    let exited = false;
    let settled = false;
    let idle: NodeJS.Timeout | undefined;
    const abort = () => stopCommand(child);
    options.signal.addEventListener('abort', abort, { once: true });
    const settle = (outcome: TaskOutcome) => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      options.signal.removeEventListener('abort', abort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(outcome);
    };
    const outcome = (code: number | null): TaskOutcome => {
      if (options.signal.aborted) return { status: 'stopped' };
      const errorCode = sandboxFailure(code, stderrTail, command.denialSignatures);
      return {
        status: code === 0 ? 'completed' : 'failed',
        exitCode: code,
        ...(errorCode && { errorCode }),
      };
    };
    const awaitIdle = (code: number | null) => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => settle(outcome(code)), 100);
    };
    const append = (chunk: Buffer) => {
      options.onData(chunk);
      if (exited) awaitIdle(child.exitCode);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4096);
      append(chunk);
    });
    child.on('error', (error: NodeJS.ErrnoException) =>
      settle({
        status: 'failed',
        error: error.message,
        ...(command.denialSignatures.length &&
        ['ENOENT', 'EPERM', 'EACCES'].includes(error.code ?? '')
          ? { errorCode: SANDBOX_UNAVAILABLE }
          : {}),
      }),
    );
    child.on('exit', (code) => {
      exited = true;
      awaitIdle(code);
    });
    child.on('close', (code) => settle(outcome(code)));
    options.onStart?.(child.pid);
  });
}

export function sandboxCommandTool(
  meta: SessionRow,
  mode?: ExecutionMode,
  taskParent?: TaskParent,
): ToolDefinition | null {
  const policy = resolvePolicy(meta, mode);
  if (policy.directories.length === 0) return null;
  const session = ownerRow(meta).id;
  const remote = policy.directories[0]?.remote;
  return {
    name: 'command',
    label: 'Command',
    description:
      'Run a shell command in the session working directory under the current file sandbox. Writes outside the permitted roots are denied by the operating system; retry once with sandbox_permissions plus a justification when a wider mode is genuinely required. Output goes to stdout. A foreground timeout stops the command inside a program. Only native execution can automatically move timed-out commands to the background when capacity allows. Read errorCode and backgroundUnavailable before retrying.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        timeout: {
          type: 'number',
          exclusiveMinimum: 0,
          description:
            'Execution wait in seconds, excluding user approval; default 120, capped at 600. For background work, set background to true when available.',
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
    } as ToolDefinition['parameters'],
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
      const shell = sessionShell(session);
      const bashPath =
        !remote &&
        process.platform === 'win32' &&
        effective === 'danger-full-access' &&
        shell === 'auto'
          ? hostPorts().paths.bash()
          : '';
      const bash = bashPath && existsSync(bashPath) ? bashPath : undefined;
      const interpreter = remote
        ? 'bash'
        : resolveCommandShell(
            shell,
            process.platform === 'win32',
            effective === 'danger-full-access',
            Boolean(bash),
          );
      const executionShell =
        shell === 'sh' && !remote && process.platform !== 'win32' ? 'sh' : interpreter;
      const permission = commandPermission(
        remote ? policy : { ...policy, protectedRoots: externalProtectedPaths(true) },
        {
          command,
          shell: executionShell,
          background,
          readOnly: taskParent?.readOnly === true,
          escalation: wider,
        },
      );
      if (permission.decision === 'outside')
        return commandResult(
          {
            error: 'The requested output is outside the writable roots.',
            errorCode: 'SANDBOX_DENIED',
            ...sandboxAdvice('SANDBOX_DENIED', effective, Boolean(remote), permission.target),
          },
          true,
        );
      if (permission.decision === 'deny')
        return commandResult({ error: permission.error, errorCode: 'PERMISSION_DENIED' }, true);
      const evidence =
        remote || (permission.decision === 'allow' && permission.reads)
          ? undefined
          : await prepareCommand(
              policy,
              command,
              [hostPorts().paths.storage(), hostPorts().paths.userData()],
              cancellation,
              executionShell,
            );
      if (evidence?.reason)
        return commandResult({ error: evidence.reason, errorCode: 'PERMISSION_DENIED' }, true);
      const manual = policy.mode !== 'full' && evidence?.review;
      if (permission.decision === 'ask' || manual) {
        const ask = permission.decision === 'ask' ? permission : undefined;

        const approval = await authorize(
          {
            kind: 'command',
            shell: executionShell,
            background,
            session,
            command,
            cwd: policy.cwd,
            ...(remote && { remote: { host: remote.host, port: remote.port } }),
            sandbox: policy.sandbox,
            grant: manual ? undefined : ask?.grant,
            reason: ask?.reason ?? (manual ? t('core.permission_script_effect') : undefined),
            projectScript: ask?.projectScript,
            ...(wider && { escalation: { mode: wider, justification: justification! } }),
            signal: cancellation,
          },
          manual ? undefined : ask?.review,
          true,
        );
        if (!approval.approved)
          return commandResult(
            {
              error: deniedMessage(
                wider ? `Sandbox escalation to "${wider}" was not approved` : 'Command did not run',
                approval,
              ),
              errorCode: wider
                ? `SANDBOX_ESCALATION_${approval.reason.toUpperCase()}`
                : approvalErrorCode(approval),
            },
            true,
          );
        cancellation.throwIfAborted();
      }
      if (permission.decision === 'allow' && permission.reads) {
        const result = await runVcsReads(permission.reads, policy.directories[0]!, cancellation);
        return commandResult(
          {
            exitCode: result.exitCode ?? null,
            output: result.output,
            ...(result.error && { error: result.error }),
            ...(result.output_truncated && { output_truncated: true }),
          },
          result.exitCode !== 0,
        );
      }
      const capture = new CommandOutput(session);
      let transportLost = 0;
      const run = async (
        _command: string,
        options: {
          signal: AbortSignal;
          taskId?: string;
          onData: (chunk: Buffer) => void;
          onStart?: (processId?: number) => void;
        },
      ): Promise<TaskOutcome> => {
        const append = (chunk: Buffer) => {
          capture.append(chunk);
          options.onData(chunk);
        };
        if (remote) {
          options.onStart?.();
          let outputTail = '';
          const result = await helperSession(remote).exec(command, {
            ...(options.taskId && { id: options.taskId }),
            cwd: policy.cwd,
            signal: options.signal,
            onData(chunk) {
              append(chunk);
              outputTail = (outputTail + chunk.toString('utf8')).slice(-4096);
            },
            ...(effective !== 'danger-full-access' && {
              sandbox: { mode: effective, roots: policy.writableRoots },
            }),
          });
          transportLost += result.lost;
          const stopped = options.signal.aborted || result.state === 'cancelled';
          const errorCode =
            !stopped && effective !== 'danger-full-access' && result.state === 'exited'
              ? sandboxFailure(result.code, outputTail)
              : undefined;
          return {
            status: stopped ? 'stopped' : result.code === 0 ? 'completed' : 'failed',
            exitCode: result.code,
            ...(errorCode && { errorCode }),
          };
        }
        const recheck = async (): Promise<TaskOutcome | undefined> => {
          const error = await evidence?.verify(options.signal);
          options.signal.throwIfAborted();
          if (error) return { status: 'failed', error, errorCode: 'PERMISSION_DENIED' };
        };
        if (effective === 'danger-full-access') {
          if (bash) {
            const { createLocalBashOperations } = await loadPi();
            const failure = await recheck();
            if (failure) return failure;
            options.onStart?.();
            return localBash(createLocalBashOperations({ shellPath: bash }), policy.cwd)(command, {
              ...options,
              onData: append,
            });
          }
          const failure = await recheck();
          if (failure) return failure;
          return spawnConfined(
            { argv: shellCommand(command, shell), enforcement: 'full', denialSignatures: [] },
            {
              cwd: policy.cwd,
              signal: options.signal,
              onData: append,
              env: commandEnvironment(),
              ...(options.onStart && { onStart: options.onStart }),
            },
          );
        }
        let confined: ConfinedCommand;
        try {
          confined = await confine(shellCommand(command, shell), {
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
          const failure = await recheck();
          if (failure) return failure;
          return await spawnConfined(confined, {
            cwd: policy.cwd,
            signal: options.signal,
            onData: append,
            env: { ...sandboxEnvironment(), ...confined.env },
            ...(options.onStart && { onStart: options.onStart }),
          });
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
        (result.outcome.status === 'completed' || result.outcome.exitCode != null) &&
          transportLost === 0,
      );
      return commandResult(
        {
          exitCode: result.outcome.exitCode ?? null,
          ...output,
          ...(result.outcome.error && { error: result.outcome.error }),
          ...(result.outcome.timedOut && { timedOut: true, errorCode: 'BASH_TIMEOUT' }),
          ...(result.outcome.errorCode && { errorCode: result.outcome.errorCode }),
          ...sandboxAdvice(result.outcome.errorCode, effective, Boolean(remote)),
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
