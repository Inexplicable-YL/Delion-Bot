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
import { localBash, startBash, type TaskParent } from '../tasks';
import { shellQuote, targetKey } from '../../remote/transport';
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
import { redactModelPaths } from './model-paths';
import { ownerRow, scopedDirectories, type ExecutionMode, type ScopedDirectory } from './mode';
import {
  commandCopyTarget,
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

function shellCommand(command: string, directories: readonly ScopedDirectory[]) {
  let quote = '';
  let escaped = false;
  let result = '';
  const roots = /\/(?:privacy|share|project)(?=$|[/\s"'<>|&);])/y;
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (!escaped && char === '/' && (index === 0 || /[\s"'=<>|&(;]/.test(command[index - 1]!))) {
      roots.lastIndex = index;
      const match = roots.exec(command)?.[0];
      const directory = match && directories.find(({ name }) => name === match);
      if (directory) {
        const host = directory.remote ? directory.host : directory.host.replaceAll('\\', '/');
        result += quote + shellQuote(host) + quote;
        index += directory.name.length - 1;
        continue;
      }
    }
    result += char;
    if (escaped) escaped = false;
    else if (char === '\\' && quote !== "'") escaped = true;
    else if (char === quote) quote = '';
    else if (!quote && (char === '"' || char === "'")) quote = char;
  }
  return result;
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
      { env: {}, windowsHide: true, timeout: 12_000, maxBuffer: 1024 * 1024 },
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
  if (directories.length) {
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
  }
  const roots = root.name === '/privacy' ? ['/privacy', '/share'] : hasInputs ? [] : ['/project'];
  return {
    kind: 'shell' as const,
    readOnly: directories.length > 0 && readOnlyCommand(command, shell, roots),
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
      'Run a command under the current session permissions. Use the command syntax in the permission instructions. Optional files are addressed as inputs/1, inputs/2, and so on. Use stdout for results. Read the output before retrying a failed command.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        files: { type: 'array', items: { type: 'string' }, maxItems: 8 },
        ...(full && {
          timeout: {
            type: 'number',
            minimum: 1,
            description: 'Native command timeout in seconds.',
          },
          ...(taskParent && {
            background: {
              type: 'boolean',
              description: 'Run a native command in the background and return its task ID.',
            },
          }),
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
      const isolatedRead = mode === 'read-only' && analysis.kind === 'shell' && analysis.isolated;
      if (mode === 'read-only' && !analysis.readOnly && !isolatedRead)
        return commandResult(
          { error: 'Read-only mode only runs commands verified to make no changes.' },
          true,
        );
      const file = analysis.kind === 'file' ? analysis.file : undefined;
      const externalFile =
        file?.params.path &&
        !remote &&
        (windows ? /^[a-z]:[\\/]/i.test(file.params.path) : isAbsolute(file.params.path)) &&
        !/^\/(?:project|privacy|share)(?:\/|$)/.test(file.params.path);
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
          [analysis.source, `${analysis.target.root.name}/${analysis.target.key}`],
          cancellation,
        );
      else if (analysis.kind === 'shell') await checkInstructions?.(files, cancellation);
      const native = full && analysis.kind === 'shell' && !files.length;
      if (background && (!native || !taskParent))
        return commandResult(
          { error: 'Background execution requires a native command without input copies.' },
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
                  key: ['copy', analysis.target.root.name, analysis.target.root.host],
                  label: `复制文件到 ${analysis.target.root.name}`,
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
        const operation = file;
        const tool = fileTools.find(({ name }) => name === operation.action);
        if (tool) {
          const input =
            operation.action !== 'mkdir' && /^inputs[\\/](\d+)$/.exec(operation.params.path ?? '');
          const path = input ? files[Number(input[1]) - 1] : operation.params.path;
          if (!input || path)
            return tool.execute(id, { ...operation.params, path }, cancellation, onUpdate, context);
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
      const capture = new CommandOutput(session);
      if (plan) {
        try {
          const result = await executeCommandPlan(
            plan,
            directories,
            files,
            session,
            cancellation,
            (text) => capture.append(Buffer.from(text)),
            full,
          );
          return commandResult(
            {
              ...result,
              ...(await capture.result(redactModelPaths(directories), !result.output_truncated)),
            },
            result.exitCode !== 0,
          );
        } catch (error) {
          return commandResult(
            {
              ...(await capture.result(redactModelPaths(directories))),
              error:
                error instanceof Error
                  ? redactModelPaths(directories)(error.message)
                  : 'Unable to complete the command read.',
            },
            true,
          );
        }
      }
      if (native) {
        const script = shellCommand(command, directories);
        const backend = remote && remoteBackend(remote);
        const operations = backend
          ? backend.bash
          : (await loadPi()).createLocalBashOperations({ shellPath: hostPorts().paths.bash() });
        const run = localBash(operations, root.host);
        cancellation.throwIfAborted();
        if (background && taskParent) {
          const taskId = startBash(taskParent, command, timeout, (_command, options) =>
            backend ? backend.runInBackground(script, root.host, options) : run(script, options),
          );
          return commandResult({ taskId });
        }
        const result = await run(script, {
          signal: cancellation,
          timeout,
          onData: (chunk) => capture.append(chunk),
        });
        const redact = redactModelPaths(directories);
        return commandResult(
          {
            exitCode: result.exitCode ?? null,
            ...(await capture.result(redact, result.exitCode != null)),
            ...(result.error && { error: redact(result.error) }),
          },
          result.status !== 'completed',
        );
      }
      if (!isolated)
        return commandResult({ error: 'The command isolation backend is unavailable.' }, true);
      let directory: string | undefined;
      try {
        const runDirectories = root.name === '/privacy' ? scopedDirectories(meta) : directories;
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
          if (remaining < 0)
            return commandResult({ error: 'The command input files exceed 8 MiB.' }, true);
          copies.push(bytes);
        }
        cancellation.throwIfAborted();
        if (windows) {
          const output = await runWindowsCommand(scopedFileBroker(), command, copies, cancellation);
          return commandResult(output, output.exitCode !== 0);
        }
        if (remote) {
          const output = await helperSession(remote).scopedCommand(command, copies, cancellation);
          return commandResult(output, output.exitCode !== 0);
        }
        directory = await mkdtemp(join(await realpath(tmpdir()), 'delion-command-'));
        await stageLocalInputs(directory, copies);
        cancellation.throwIfAborted();
        const output = await runMacosCommand(directory, command, cancellation);
        return commandResult(output, output.exitCode !== 0);
      } catch {
        return commandResult(
          {
            ...(await capture.result(redactModelPaths(directories))),
            error: cancellation.aborted
              ? 'The command was cancelled.'
              : 'Unable to run the command or read the input files.',
          },
          true,
        );
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
