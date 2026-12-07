import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { hostPorts } from '../../ports';
import { helperSession, type ScopedCommandResult } from '../../remote/helper';
import { remoteBackend } from '../../remote/operations';
import type { SessionRow } from '../session/store';
import { loadPi } from '../pi';
import { executeCommand, localBash, type BashRunner, type TaskParent } from '../tasks';
import { clampTimeout } from '../timeout';
import { targetKey } from '../../remote/transport';
import { deniedMessage } from './approve-tool';
import { literalCommands, readOnlyCommand } from './command-names';
import {
  commandPlan,
  commandPlanPaths,
  commandPlanPermissions,
  executeCommandPlan,
} from './command-plan';
import { CommandOutput } from './command-output';
import { macosSandboxLauncher, runMacosCommand } from './macos-command';
import { ownerRow, scopedDirectories, type ExecutionMode, type ScopedDirectory } from './mode';
import {
  commandCopyTarget,
  insideDirectories,
  copyCommandFile,
  readScopedReference,
  scopedFileBroker,
  type CheckProjectInstructions,
} from './scoped-files';

const commandResult = (value: object, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  details: undefined,
  ...(isError ? { isError: true } : {}),
});

function brokerCommand(command: string, windows: boolean) {
  if (/[\r\n|&;<>$`%!^()]/.test(command)) return null;
  const input = command.trim();
  const tokens = [
    ...input.matchAll(
      windows
        ? /(?:^|[ \t]+)("[^"]*"|[^\s"]+)(?=[ \t]|$)/g
        : /(?:^|[ \t]+)("[^"]*"|'[^']*'|[^\s"']+)(?=[ \t]|$)/g,
    ),
  ];
  if (tokens.map(([match]) => match).join('') !== input) return null;
  const [name, ...args] = tokens.map(([, part]) => part!.replace(/^(['"])(.*)\1$/, '$2'));
  const program = windows ? name?.toLowerCase() : name;
  if (windows && (program === 'get-childitem' || program === 'get-content')) {
    const [option, value] = args;
    const path = args.length === 2 && /^-(?:literal)?path$/i.test(option ?? '') ? value : option;
    if (path?.startsWith('-') || args.length > (path === option ? 1 : 2)) return null;
    if (program === 'get-childitem') return { action: 'ls', params: { path } };
    if (path) return { action: 'read', params: { path } };
  }
  if (windows ? program === 'dir' || program === 'ls' : program === 'ls' || program === '/bin/ls') {
    const paths = args.filter((arg) => (windows ? arg.toLowerCase() !== '/b' : arg !== '--'));
    if (paths.length <= 1 && !paths[0]?.startsWith('-'))
      return { action: 'ls', params: { path: paths[0] } };
  }
  if (
    windows ? program === 'type' || program === 'cat' : program === 'cat' || program === '/bin/cat'
  ) {
    const paths = args.filter((arg) => windows || arg !== '--');
    if (paths.length === 1 && !paths[0]?.startsWith('-'))
      return { action: 'read', params: { path: paths[0] } };
  }
  if (
    !windows &&
    (program === 'grep' || program === '/usr/bin/grep') &&
    args.length === 2 &&
    !args[0]?.startsWith('-')
  )
    return { action: 'grep', params: { pattern: args[0], path: args[1] } };
  if (program === 'rg' && args.length >= 1 && args.length <= 2 && !args[0]!.startsWith('-'))
    return { action: 'grep', params: { pattern: args[0], path: args[1] } };
  if (!windows && program === 'find' && args.length === 3 && args[1] === '-name')
    return { action: 'find', params: { path: args[0], pattern: args[2] } };
  if (program === 'mkdir' || (windows && program === 'md')) {
    const paths = args.filter((arg) => windows || (arg !== '-p' && arg !== '--'));
    if (paths.length === 1 && !paths[0]?.startsWith('-'))
      return { action: 'mkdir', params: { path: paths[0] } };
  }
  return null;
}

async function stageLocalInputs(directory: string, copies: readonly Buffer[]) {
  const inputs = join(directory, 'inputs');
  await mkdir(inputs, { mode: 0o700 });
  for (const [index, bytes] of copies.entries())
    await writeFile(join(inputs, String(index + 1)), bytes, { flag: 'wx', mode: 0o400 });
}

export function runWindowsCommand(
  broker: string,
  command: string,
  inputs: readonly Buffer[],
  signal: AbortSignal,
): Promise<ScopedCommandResult> {
  return new Promise((resolve) => {
    const child = execFile(
      broker,
      ['--command'],
      { env: {}, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        signal.removeEventListener('abort', cancel);
        if (!error && !signal.aborted) {
          try {
            resolve(JSON.parse(stdout));
            return;
          } catch {}
        }
        resolve({
          exitCode: null,
          output: '',
          error: 'The scoped Windows command did not complete.',
        });
      },
    );
    const cancel = () => child.stdin?.end();
    child.stdin?.on('error', () => {});
    if (signal.aborted) cancel();
    else {
      signal.addEventListener('abort', cancel, { once: true });
      child.stdin?.write(
        JSON.stringify({ command, inputs: inputs.map((bytes) => bytes.toString('base64')) }),
      );
    }
  });
}

function analyzeCommand(
  command: string,
  shell: 'bash' | 'cmd',
  root: ScopedDirectory,
  directories: ScopedDirectory[],
  hasInputs: boolean,
  isolated: boolean,
) {
  const windows = shell === 'cmd';
  const file = brokerCommand(command, windows);
  const plan = commandPlan(command, shell, directories, hasInputs);
  if (file) return { kind: 'file' as const, file, plan, readOnly: file.action !== 'mkdir' };
  if (!hasInputs && !root.remote) {
    const commands = literalCommands(command, shell);
    const [name, ...args] = commands?.length === 1 ? commands[0]! : [];
    if (name === 'cp' || (windows && name?.toLowerCase() === 'copy')) {
      if (args[0] === '--' && name === 'cp') args.shift();
      const [source, destination] = args;
      if (
        args.length === 2 &&
        source &&
        destination &&
        !source.startsWith('-') &&
        !destination.startsWith('-') &&
        !/[?*]/.test(source + destination)
      ) {
        const target = commandCopyTarget(directories, destination);
        if (target) return { kind: 'copy' as const, source, target, readOnly: false };
      }
    }
  }
  if (plan) return { kind: 'plan' as const, plan, readOnly: plan.readOnly };
  const roots = hasInputs ? [] : directories.map(({ host }) => host);
  return {
    kind: 'shell' as const,
    readOnly: readOnlyCommand(command, shell, roots),
    isolated:
      isolated && hasInputs && /^(?:exec\s+)?(?:\/(?:bin|usr\/bin)\/)?(?:awk|sed)\s/.test(command),
  };
}

export function sandboxCommandTool(
  meta: SessionRow,
  fileTools: ToolDefinition[],
  mode: ExecutionMode,
  checkInstructions?: CheckProjectInstructions,
  taskParent?: TaskParent,
): ToolDefinition | null {
  const full = mode === 'full';
  const automatic = mode === 'auto-approval';
  const directories = scopedDirectories(meta);
  const owner = ownerRow(meta);
  const root = directories[0];
  if (!root) return null;
  const remote = root.remote;
  const windows = !remote && process.platform === 'win32';
  const shell = windows ? 'cmd' : 'bash';
  const isolated =
    Boolean(remote) ||
    (windows
      ? existsSync(scopedFileBroker())
      : process.platform === 'darwin' && existsSync(macosSandboxLauncher));
  const { id: session } = owner;
  return {
    name: 'sandbox_command',
    label: 'Sandbox command',
    description:
      'Run a command under the current session permissions. Use the command syntax in the permission instructions. Optional files are addressed as inputs/1, inputs/2, and so on. Use stdout for results. Deadline expiry moves a running command to the background only when a controller and job capacity are available; otherwise it stops the command. Read errorCode and backgroundUnavailable before retrying.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        files: { type: 'array', items: { type: 'string' }, maxItems: 8 },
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
      },
      required: ['command'],
    } as unknown as ToolDefinition['parameters'],
    async execute(
      id,
      {
        command,
        files = [],
        timeout,
        background = false,
      }: { command: string; files?: string[]; timeout?: number; background?: boolean },
      signal,
      onUpdate,
      context,
    ) {
      const cancellation = signal ?? new AbortController().signal;
      const timeoutMs = clampTimeout(timeout, 120, 600) * 1000;
      files = [...files];
      if (cancellation.aborted || command.includes('\0'))
        return commandResult({ error: 'The command is invalid or was cancelled.' }, true);
      const analysis = analyzeCommand(
        command,
        shell,
        root,
        directories,
        files.length > 0,
        isolated,
      );
      const isolatedRead = mode === 'plan' && analysis.kind === 'shell' && analysis.isolated;
      if (mode === 'plan' && !analysis.readOnly && !isolatedRead)
        return commandResult(
          { error: 'Plan Mode only runs verified non-mutating commands or isolated checks.' },
          true,
        );
      const file = analysis.kind === 'file' ? analysis.file : undefined;
      const externalFile =
        file?.params.path &&
        !remote &&
        (windows ? /^[a-z]:[\\/]/i.test(file.params.path) : isAbsolute(file.params.path)) &&
        !insideDirectories(file.params.path, directories);
      const plan =
        analysis.kind === 'plan' ||
        (analysis.kind === 'file' && !externalFile && mode === 'approval')
          ? analysis.plan
          : null;
      const delegatedMkdir =
        analysis.kind === 'file' &&
        analysis.file.action === 'mkdir' &&
        !plan &&
        fileTools.some(({ name }) => name === 'mkdir');
      if (plan) await checkInstructions?.(commandPlanPaths(plan, files), cancellation);
      else if (analysis.kind === 'copy')
        await checkInstructions?.(
          [analysis.source, `${analysis.target.root.host}/${analysis.target.key}`],
          cancellation,
        );
      else if (analysis.kind === 'shell') await checkInstructions?.(files, cancellation);
      const native = full && analysis.kind === 'shell' && !files.length;
      if (background && (!taskParent || analysis.kind === 'file' || analysis.kind === 'copy'))
        return commandResult(
          { error: 'Background execution requires a command runner and a task controller.' },
          true,
        );
      if (
        (mode === 'approval' && !delegatedMkdir) ||
        (automatic && (plan?.requiresApproval || (analysis.kind === 'shell' && !analysis.readOnly)))
      ) {
        const permissions = plan
          ? commandPlanPermissions(plan)
          : analysis.kind === 'copy'
            ? [
                {
                  key: ['copy', analysis.target.root.host],
                  label: `复制文件到 ${analysis.target.root.host}`,
                },
              ]
            : [];
        const grant = permissions.length
          ? {
              keys: [
                ...new Set(
                  permissions.map(
                    ({ key }) =>
                      'broker-command:' +
                      JSON.stringify([root.host, remote ? targetKey(remote) : 'local', ...key]),
                  ),
                ),
              ],
              label: [...new Set(permissions.map(({ label }) => label))].join('、'),
            }
          : undefined;
        const approval = await hostPorts().desktop.approve?.({
          kind: 'command',
          session,
          command,
          files,
          signal: cancellation,
          ...(remote && { remote: remote.host }),
          ...(grant && { grant }),
        });
        if (!approval?.approved || cancellation.aborted)
          return commandResult({ error: deniedMessage('Command not approved', approval) }, true);
      }
      if (file && !plan) {
        const tool = fileTools.find(({ name }) => name === file.action);
        if (tool) {
          const input =
            file.action !== 'mkdir' && /^inputs[\\/](\d+)$/.exec(file.params.path ?? '');
          const path = input ? files[Number(input[1]) - 1] : file.params.path;
          if (!input || path)
            return tool.execute(id, { ...file.params, path }, cancellation, onUpdate, context);
        }
        return commandResult({ error: 'Unable to access the file required by the command.' }, true);
      }
      if (analysis.kind === 'copy') {
        try {
          const result = await copyCommandFile(
            directories,
            analysis.source,
            analysis.target,
            cancellation,
            full,
          );
          return commandResult(
            { exitCode: result.error ? 1 : 0, output: '', ...result },
            Boolean(result.error),
          );
        } catch {
          return commandResult({ error: 'Unable to copy the file.' }, true);
        }
      }
      if (!native && !plan && !isolated)
        return commandResult({ error: 'The command isolation backend is unavailable.' }, true);
      const capture = new CommandOutput(session);
      let output: ScopedCommandResult | undefined;
      const run: BashRunner = async (_command, options) => {
        const cancellation = options.signal;
        const append = (chunk: Buffer) => {
          capture.append(chunk);
          options.onData(chunk);
        };
        let directory: string | undefined;
        try {
          cancellation.throwIfAborted();
          if (plan) {
            options.onStart?.();
            output = {
              ...(await executeCommandPlan(
                plan,
                directories,
                files,
                session,
                cancellation,
                (text) => append(Buffer.from(text)),
                full,
              )),
              output: '',
            };
          } else if (native) {
            const backend = remote && remoteBackend(remote);
            const operations = backend
              ? backend.bash
              : (await loadPi()).createLocalBashOperations({ shellPath: hostPorts().paths.bash() });
            cancellation.throwIfAborted();
            options.onStart?.();
            const result = backend
              ? await backend.runInBackground(command, root.host, {
                  signal: cancellation,
                  onData: append,
                })
              : await localBash(operations, root.host)(command, {
                  signal: cancellation,
                  onData: append,
                });
            output = {
              exitCode: result.exitCode ?? null,
              output: '',
              ...(result.error && { error: result.error }),
            };
            return result;
          } else {
            const runDirectories =
              owner.project_id === null ? scopedDirectories(meta) : directories;
            let remaining = 8 * 1024 * 1024;
            const copies = [];
            for (const path of files) {
              cancellation.throwIfAborted();
              const { data } = await readScopedReference(
                meta,
                path,
                'read',
                cancellation,
                runDirectories,
              );
              const bytes = Buffer.from(data ?? '', 'base64');
              remaining -= bytes.byteLength;
              if (remaining < 0) throw new Error('The command input files exceed 8 MiB.');
              copies.push(bytes);
            }
            cancellation.throwIfAborted();
            if (windows) {
              options.onStart?.();
              output = await runWindowsCommand(scopedFileBroker(), command, copies, cancellation);
            } else if (remote) {
              options.onStart?.();
              output = await helperSession(remote).scopedCommand(command, copies, cancellation);
            } else {
              directory = await mkdtemp(join(await realpath(tmpdir()), 'delion-command-'));
              await stageLocalInputs(directory, copies);
              cancellation.throwIfAborted();
              options.onStart?.();
              output = await runMacosCommand(directory, command, cancellation);
            }
            append(Buffer.from(output.output));
          }
          return {
            status: cancellation.aborted
              ? 'stopped'
              : output.exitCode === 0 && !output.error
                ? 'completed'
                : 'failed',
            exitCode: output.exitCode,
            ...(output.error && { error: output.error }),
          };
        } catch (error) {
          return {
            status: cancellation.aborted ? 'stopped' : 'failed',
            error: error instanceof Error ? error.message : 'Unable to run the command.',
          };
        } finally {
          if (directory) await rm(directory, { recursive: true, force: true });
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
      return commandResult(
        {
          ...output,
          exitCode: result.outcome.exitCode ?? null,
          ...(await capture.result(
            result.outcome.status === 'completed' || result.outcome.exitCode != null,
          )),
          ...(result.outcome.error && { error: result.outcome.error }),
          ...(result.outcome.timedOut && { timedOut: true, errorCode: 'BASH_TIMEOUT' }),
          ...(result.outcome.errorCode && { errorCode: result.outcome.errorCode }),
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
