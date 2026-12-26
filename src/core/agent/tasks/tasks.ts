import { t as i18nT } from '../../protocol/i18n';
import { commandEnvironment } from '../session/command-environment';
import { fuseOutput, runWithBackgroundLimit } from './command-limits';
import { afterTaskReads } from './program-reads';
import { taskList } from './task-list';
import type { SubagentProgress } from './subagent-progress';
import { readTaskOutput } from './task-output';
import { StringDecoder } from 'node:string_decoder';
import { readLog, replyPreview, taskPageBytes } from './task-log';
import { execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, openSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';
import type { BashOperations, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { BackgroundTaskView, TaskNoticeDetails, TaskStatus } from '../../protocol/agent';
import type { RemoteTarget } from '../../remote/transport';
import { hostPorts } from '../../ports';
import {
  defaultSessionPreferences,
  type SessionPreferences,
} from '../../protocol/session-preferences';
import { clampTimeout, deadline, hasDeadline, timeoutOf, withDeadline } from '../tools/timeout';

export interface TaskNotice {
  text: string;
  details: TaskNoticeDetails;
  collected?: boolean;
  notified?: boolean;
}

export interface StartedTask {
  id: string;
  kind: 'bash' | 'subagent';
  label: string;
  startedAt: number;
  full_output_path?: string;
  processId?: number;
  processStart?: string;
  remoteTarget?: RemoteTarget;
  cursor?: number;
  outputTruncated?: boolean;
}

export type CommandLimits = Pick<
  SessionPreferences,
  'backgroundTimeout' | 'outputRateLimit' | 'outputLimit'
>;

export interface TaskParent {
  id: string;
  readonly readOnly?: boolean;
  readonly backgroundLimit?: number;
  readonly commandLimits?: CommandLimits;
  permissionOwner?: string;
  readonly remoteTarget?: RemoteTarget;
  publish(): void;
  deliver(notice: TaskNotice, wake: boolean): Promise<void>;
  recordStart?(task: StartedTask): void;
  recordCompletion?(task: FinishedTask): void;
  recordProcess?(taskId: string, processId: number, processStart: string): void;
  recordState?(
    taskId: string,
    state: {
      collected?: boolean;
      notified?: boolean;
      cursor?: number;
      outputTruncated?: boolean;
    },
  ): void;
  readTaskRecord?(taskId: string): StoredTask | undefined;
  listTaskRecords?(taskId?: string): StoredTask[];
  trackCommand?(): Promise<() => Promise<void>> | undefined;
}

export interface TaskOutcome {
  status: Exclude<TaskStatus, 'running'>;
  exitCode?: number | null;
  reply?: string | null;
  error?: string;
  timedOut?: boolean;
  errorCode?: string;
  backgroundUnavailable?: 'capacity' | 'controller';
}

export type FinishedTask = BackgroundTaskView & {
  status: TaskOutcome['status'];
  finishedAt: number;
  exitCode?: number | null;
  reply?: string | null;
  error?: string;
  errorCode?: string;
  timedOut?: boolean;
  full_output_path?: string;
  notified?: boolean;
  collected?: boolean;
  notice?: TaskNotice;
  cursor?: number;
  outputTruncated?: boolean;
};

export interface StoredTask {
  id: string;
  kind: 'bash' | 'subagent';
  label: string;
  status: TaskStatus;
  startedAt: number;
  finishedAt: number | null;
  exitCode: number | null;
  notified: boolean;
  collected: boolean;
  full_output_path?: string;
  error?: string | null;
  errorCode?: string;
  timedOut?: boolean;
  reply?: string | null;
  cursor: number;
  outputTruncated: boolean;
}

interface BackgroundTask {
  id: string;
  parent: TaskParent;
  kind: 'bash' | 'subagent';
  label: string;
  startedAt: number;
  finishedAt?: number;
  status: TaskStatus;
  outcome?: TaskOutcome;
  stoppedBy?: 'user' | 'model' | 'session' | 'permissions';
  stop: () => void;
  settled: Promise<void>;
  log?: string;
  tail: string;
  progress?: SubagentProgress;
  attached?: boolean;
  waiters?: Set<() => void>;
  started?: boolean;
  cursor?: number;
  completion?: TaskNotice;
  notifyUnread?: () => void;
  collected?: boolean;
  flush?: () => Promise<void>;
  outputTruncated?: boolean;
  outputLines?: number;
  disposed?: boolean;
  processId?: number;
  processStart?: string;
  remoteTarget?: RemoteTarget;
}

const tasks = new Map<string, BackgroundTask>();
const TAIL_CHARS = 4000;
const NOTICE_LINES = 20;

const MIB = 1024 * 1024;

let logDirectory: string | undefined;
function logDir() {
  if (!logDirectory) {
    logDirectory = join(hostPorts().paths.userData(), 'background-tasks');
    mkdirSync(logDirectory, { recursive: true });
  }
  return logDirectory;
}

export function taskOutputDirectory(parentId: string) {
  return join(logDir(), parentId);
}

export function removeTaskOutput(path: string) {
  const target = resolve(path);
  const relativePath = relative(resolve(logDir()), target);
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) return;
  rmSync(target, { force: true });
  try {
    rmdirSync(dirname(target));
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' &&
      (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
      (error as NodeJS.ErrnoException).code !== 'EEXIST'
    )
      throw error;
  }
}

export function processStartTime(pid: number) {
  if (process.platform === 'win32') {
    try {
      const value = execFileSync(
        join(hostPorts().paths.bundled('scopedfs'), 'scopedfs.exe'),
        ['--process-start', String(pid)],
        {
          encoding: 'utf8',
          timeout: 4_000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ).trim();
      return value || undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const value = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2_000,
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export function stopProcessTree(pid: number) {
  if (process.platform === 'win32') {
    try {
      execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(pid), '/T', '/F'],
        { stdio: 'ignore', timeout: 5_000 },
      );
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    try {
      process.kill(pid, 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  }
}

export function trackTask(
  task: Omit<BackgroundTask, 'startedAt' | 'status' | 'tail' | 'settled'> & { tail?: string },
  done: Promise<TaskOutcome>,
) {
  const entry: BackgroundTask = {
    ...task,
    tail: task.tail ?? '',
    cursor: 0,
    startedAt: Date.now(),
    status: 'running',
    settled: done
      .catch((error: unknown): TaskOutcome => ({
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      }))
      .then((outcome) => {
        entry.progress?.finish();
        if (entry.stoppedBy === 'user')
          outcome = {
            ...outcome,
            status: 'stopped',
            error:
              'The user stopped it manually in the background task panel. Do not restart it unless the user asks.',
          };
        const finishedAt = Date.now();
        Object.assign(entry, { status: outcome.status, outcome, finishedAt });
        const awaited = entry.waiters?.size;
        const suppressed = entry.disposed || entry.stoppedBy === 'session';
        if (!suppressed && !entry.attached) {
          const completion = notice(entry);
          entry.completion = completion;
          entry.notifyUnread = () => {
            if (entry.disposed || completion.collected || completion.notified) return;
            void entry.parent
              .deliver(completion, entry.stoppedBy !== 'permissions')
              .catch((error: unknown) => console.error('??????????', error));
          };
        }
        try {
          entry.parent.recordCompletion?.({
            id: entry.id,
            kind: entry.kind,
            label: entry.label,
            status: outcome.status,
            startedAt: entry.startedAt,
            finishedAt,
            exitCode: outcome.exitCode,
            reply: outcome.reply ?? null,
            ...(entry.log && { full_output_path: entry.log }),
            ...(outcome.error && { error: outcome.error }),
            ...(outcome.errorCode && { errorCode: outcome.errorCode }),
            ...(outcome.timedOut && { timedOut: true }),
            notified: entry.completion?.notified ?? false,
            collected: entry.collected ?? false,
            cursor: entry.cursor ?? 0,
            outputTruncated: entry.outputTruncated === true,
            ...(entry.completion && { notice: entry.completion }),
          });
        } catch (error) {
          console.error(i18nT('core.failed_to_save_background'), error);
        }
        for (const resolve of entry.waiters ?? []) resolve();
        if (suppressed) return;
        entry.parent.publish();
        if (!awaited) {
          entry.notifyUnread?.();
          delete entry.notifyUnread;
        }
      }),
  };
  tasks.set(entry.id, entry);
  if (!entry.attached) recordStarted(entry);
  entry.parent.publish();
  return entry;
}

function recordStarted(task: BackgroundTask) {
  const processStart =
    task.processStart ?? (task.processId ? processStartTime(task.processId) : undefined);
  if (processStart) task.processStart = processStart;
  task.parent.recordStart?.({
    id: task.id,
    kind: task.kind,
    label: task.label,
    startedAt: task.startedAt,
    ...(task.log && { full_output_path: task.log }),
    ...(task.processId && processStart && { processId: task.processId, processStart }),
    ...(task.remoteTarget && { remoteTarget: task.remoteTarget }),
    ...(task.cursor !== undefined && { cursor: task.cursor }),
    ...(task.outputTruncated !== undefined && { outputTruncated: task.outputTruncated }),
  });
}

export const taskRunning = (id: string) => tasks.get(id)?.status === 'running';

export function forgetFinishedTask(id: string) {
  const task = tasks.get(id);
  if (task?.status === 'running') return;
  if (task?.completion) task.completion.collected = true;
  tasks.delete(id);
}

export function markTaskNotified(parentId: string, details: TaskNoticeDetails) {
  const task = tasks.get(details.taskId);
  if (task?.parent.id === parentId && task.completion?.details.noticeId === details.noticeId)
    task.completion.notified = true;
}

export function taskHistory(parentId: string) {
  return [...tasks.values()]
    .filter((task) => task.parent.id === parentId)
    .map(
      ({
        id,
        kind,
        label,
        startedAt,
        finishedAt,
        status,
        outcome,
        completion,
        collected,
        log,
      }) => ({
        id,
        kind,
        label,
        startedAt,
        finishedAt,
        status,
        exitCode: outcome?.exitCode,
        notified: completion?.notified ?? false,
        collected: collected ?? false,
        full_output_path: log,
      }),
    );
}

export function runningTasks(parentId: string): BackgroundTaskView[] {
  return [...tasks.values()]
    .filter((task) => task.parent.id === parentId && task.status === 'running')
    .map(({ id, kind, label, startedAt }) => ({ id, kind, label, startedAt }));
}

export const canStartTask = (parent: TaskParent) =>
  runningTasks(parent.id).length <
  (parent.backgroundLimit ?? defaultSessionPreferences.backgroundLimit);

export function stopUserTask(parentId: string, id: string) {
  ownTask(parentId, id);
  stopTask(id, 'user');
}

export function stopTask(
  id: string,
  by: NonNullable<BackgroundTask['stoppedBy']>,
  kind?: BackgroundTask['kind'],
) {
  const task = tasks.get(id);
  if (task?.status !== 'running' || (kind && task.kind !== kind)) return;
  task.stoppedBy ??= by;
  task.stop();
}

export function stopSessionTasks(
  parentId: string,
  matches: (kind: BackgroundTask['kind']) => boolean = () => true,
) {
  for (const task of tasks.values())
    if (task.parent.id === parentId && matches(task.kind)) stopTask(task.id, 'session');
}

export async function disposeSessionTasks(parentId: string) {
  const owned = [...tasks.values()].filter((task) => task.parent.id === parentId);
  for (const task of owned) task.disposed = true;
  stopSessionTasks(parentId);
  await Promise.all(owned.map((task) => task.settled));
  for (const task of owned) if (tasks.get(task.id) === task) tasks.delete(task.id);
}

export function stopSessionCommands(parentId: string) {
  for (const task of tasks.values())
    if ((task.parent.permissionOwner ?? task.parent.id) === parentId && task.kind === 'bash')
      stopTask(task.id, 'permissions');
}

export async function stopAllTasks() {
  const running = [...tasks.values()].filter((task) => task.status === 'running');
  for (const task of running) stopTask(task.id, 'session');
  await Promise.all(running.map((task) => task.settled));
}

const statusText = (outcome: TaskOutcome) =>
  outcome.status === 'completed'
    ? 'completed'
    : outcome.status === 'stopped'
      ? `stopped${outcome.error ? `: ${outcome.error}` : ''}`
      : outcome.exitCode != null
        ? `failed (exit code ${outcome.exitCode})`
        : `failed${outcome.error ? `: ${outcome.error}` : ''}`;

function notice(task: BackgroundTask): TaskNotice {
  const outcome = task.outcome!;
  const durationMs = task.finishedAt! - task.startedAt;
  const tailLines = task.tail
    .replace(/\r?\n$/, '')
    .split('\n')
    .slice(-NOTICE_LINES);
  const tail = tailLines.join('\n');
  const output = task.log ? readLog(task.log, 0, TAIL_CHARS) : undefined;
  const headLines =
    output?.text
      .replace(/\r?\n$/, '')
      .split('\n')
      .slice(0, NOTICE_LINES) ?? [];
  const head = headLines.join('\n');
  const omittedLines = Math.max(0, (task.outputLines ?? 0) - headLines.length - tailLines.length);
  const previewTruncated =
    output &&
    (output.end < output.size ||
      (task.outputLines ?? 0) > NOTICE_LINES * 2 ||
      task.outputTruncated);
  const outputText = output?.text.trimEnd() ?? tail;
  const lines = [
    `Background task finished (taskId: ${task.id})`,
    task.kind === 'bash'
      ? `Source: bash\nCommand: ${task.label}`
      : `Source: subagent\nTask: ${task.label}`,
    `Status: ${statusText(outcome)}`,
    `Duration: ${(durationMs / 1000).toFixed(1)}s`,
    ...(task.stoppedBy === 'permissions'
      ? ['Session permissions changed while the command was running.']
      : []),
    ...(task.log ? [`full_output_path: ${task.log}`] : []),
    ...(task.log
      ? [
          task.outputTruncated
            ? 'Stored output: truncated at the configured output limit.'
            : 'Stored output: complete. The notification contains a preview.',
          'Use read or grep with full_output_path. Use ls or find on its parent directory to inspect this session’s logs.',
        ]
      : []),
    task.kind === 'bash'
      ? previewTruncated
        ? `${omittedLines ? `${omittedLines} lines omitted from this preview.` : 'This preview omits part of the line content.'} ${task.outputTruncated ? 'Retained' : 'Full'} output: ${task.log}\n\nOutput head:\n\`\`\`\n${head}\n\`\`\`\n\nOutput tail:\n\`\`\`\n${tail}\n\`\`\``
        : outputText
          ? `Output:\n\`\`\`\n${outputText}\n\`\`\``
          : 'No output.'
      : outcome.reply
        ? `Final reply:\n${replyPreview(task.id, outcome.reply)}`
        : 'No final reply.',
  ];

  return {
    text: lines.join('\n'),
    details: {
      taskId: task.id,
      kind: task.kind,
      label: task.label,
      status: outcome.status,
      ...(outcome.exitCode != null ? { exitCode: outcome.exitCode } : {}),
      durationMs,
      noticeId: randomUUID(),
    },
  };
}

export type BashRunner = (
  command: string,
  options: {
    signal: AbortSignal;
    taskId?: string;
    timeout?: number;
    onData: (chunk: Buffer) => void;
    onStart?: (processId?: number) => void;
  },
) => Promise<TaskOutcome>;

export function localBash(operations: BashOperations, cwd: string): BashRunner {
  return async (command, options) => {
    try {
      const { exitCode } = await operations.exec(command, cwd, {
        ...options,
        env: commandEnvironment(),
      });
      return { status: exitCode === 0 ? 'completed' : 'failed', exitCode };
    } catch (error) {
      if (options.signal.aborted) return { status: 'stopped' };
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: 'failed',
        error: message.startsWith('timeout:') ? `Timed out (${options.timeout}s).` : message,
      };
    }
  };
}

export function startBash(
  parent: TaskParent,
  command: string,
  run: BashRunner,
  attached = false,
): string {
  const id = randomUUID();
  const directory = taskOutputDirectory(parent.permissionOwner ?? parent.id);
  mkdirSync(directory, { recursive: true });
  const log = join(directory, `${id}.log`);
  const file = createWriteStream(log, { fd: openSync(log, 'w', 0o600) });
  const abort = new AbortController();
  const { backgroundTimeout, outputLimit } = parent.commandLimits ?? defaultSessionPreferences;
  let written = 0;
  const tailDecoder = new StringDecoder('utf8');
  let lineBreaks = 0;
  const onData = (chunk: Buffer) => {
    const retained = chunk.subarray(0, Math.max(0, outputLimit * MIB - written));
    written += retained.length;
    if (retained.length) file.write(retained);
    const task = tasks.get(id);
    if (task) {
      for (let index = chunk.indexOf(10); index !== -1; index = chunk.indexOf(10, index + 1))
        lineBreaks += 1;
      if (chunk.length) task.outputLines = lineBreaks + (chunk.at(-1) === 10 ? 0 : 1);
      task.tail = (task.tail + tailDecoder.write(chunk))
        .slice(-TAIL_CHARS)
        .replace(/^[\udc00-\udfff]/, '');
      if (retained.length !== chunk.length && !task.outputTruncated) {
        task.outputTruncated = true;
        parent.recordState?.(id, { outputTruncated: true });
      }
    }
  };
  const logClosed = finished(file, { cleanup: true });
  const tracked = parent.trackCommand?.();
  const execution = (async () => {
    try {
      return await runWithBackgroundLimit(abort.signal, backgroundTimeout, async (signal) => {
        await tracked;
        signal.throwIfAborted();
        return run(command, {
          signal,
          taskId: id,
          onData,
          onStart: (processId) => {
            const task = tasks.get(id);
            if (!task) return;
            task.started = true;
            if (!processId) return;
            task.processId = processId;
            if (task.attached) return;
            const processStart = processStartTime(processId);
            if (!processStart) return;
            task.processStart = processStart;
            parent.recordProcess?.(id, processId, processStart);
          },
        });
      });
    } finally {
      const finalText = tailDecoder.end();
      const task = tasks.get(id);
      if (task && finalText)
        task.tail = (task.tail + finalText).slice(-TAIL_CHARS).replace(/^[\udc00-\udfff]/, '');
      file.end();
      await (
        await tracked
      )?.();
    }
  })();
  trackTask(
    {
      id,
      parent,
      kind: 'bash',
      label: command,
      stop: () => abort.abort(),
      log,
      attached,
      flush: () =>
        file.writableEnded
          ? logClosed
          : new Promise<void>((resolve, reject) =>
              file.write('', (error) => (error ? reject(error) : resolve())),
            ),
      ...(parent.remoteTarget && { remoteTarget: parent.remoteTarget }),
    },
    Promise.allSettled([execution, logClosed]).then(([outcome, logResult]) => {
      if (outcome.status === 'rejected') throw outcome.reason;
      if (logResult.status === 'rejected') throw logResult.reason;
      return outcome.value;
    }),
  );
  return id;
}

async function waitTask(task: BackgroundTask, limit: ReturnType<typeof deadline>) {
  if (task.status !== 'running') return;
  limit.signal.throwIfAborted();
  const waiters = (task.waiters ??= new Set());
  await new Promise<void>((resolve, reject) => {
    const onSettled = () => {
      waiters.delete(onSettled);
      limit.signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      waiters.delete(onSettled);
      if (timeoutOf(limit.signal, 'TASK_WAIT_TIMEOUT')) resolve();
      else reject(limit.signal.reason);
    };
    waiters.add(onSettled);
    limit.signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function executeCommand(
  parent: TaskParent | undefined,
  command: string,
  options: { timeoutMs: number; background: boolean; signal: AbortSignal },
  run: BashRunner,
): Promise<
  { kind: 'foreground'; outcome: TaskOutcome } | { kind: 'background' | 'promoted'; taskId: string }
> {
  options.signal.throwIfAborted();
  run = fuseOutput(run, parent?.commandLimits ?? defaultSessionPreferences);
  const program = hasDeadline('RUN_CODE_TIMEOUT');
  const admitted = (!program || options.background) && parent && canStartTask(parent);
  if (!admitted) {
    const backgroundUnavailable = parent ? 'capacity' : 'controller';
    const reason =
      program && !options.background
        ? 'foreground programs require explicit background:true for background work'
        : parent
          ? 'the session background job limit was reached. Use task_list and collect or stop an existing task before retrying'
          : 'no background controller is available. Use a session with background control or increase the foreground timeout before retrying';
    if (options.background)
      return {
        kind: 'foreground',
        outcome: {
          status: 'failed',
          backgroundUnavailable,
          errorCode: parent ? 'BACKGROUND_CAPACITY_EXCEEDED' : 'BACKGROUND_CONTROLLER_UNAVAILABLE',
          error: `The command was not started because ${reason}. Do not retry unchanged.`,
        },
      };
    using limit = deadline(options.signal, options.timeoutMs, 'BASH_TIMEOUT');
    let outcome: TaskOutcome;
    try {
      outcome = await withDeadline(limit, () =>
        run(command, { signal: limit.signal, onData: () => {} }),
      );
    } catch (error) {
      if (!timeoutOf(limit.signal, 'BASH_TIMEOUT')) throw error;
      outcome = { status: 'failed' };
    }
    if (limit.signal.aborted && !timeoutOf(limit.signal, 'BASH_TIMEOUT')) throw limit.signal.reason;
    return {
      kind: 'foreground',
      outcome: timeoutOf(limit.signal, 'BASH_TIMEOUT')
        ? {
            ...outcome,
            status: 'failed',
            timedOut: true,
            ...(!program && { backgroundUnavailable }),
            error: `The command exceeded ${options.timeoutMs / 1000}s and was stopped instead of moving to the background because ${reason}. Do not retry unchanged.`,
          }
        : outcome,
    };
  }
  using limit = options.background
    ? undefined
    : deadline(options.signal, options.timeoutMs, 'TASK_WAIT_TIMEOUT');
  const taskId = limit
    ? withDeadline(limit, () => startBash(parent, command, run, true))
    : startBash(parent, command, run);
  if (options.background) return { kind: 'background', taskId };
  const task = ownTask(parent.id, taskId);
  try {
    await waitTask(task, limit!);
    if (!task.outcome && task.started) {
      await task.flush?.();
      if (!task.outcome) options.signal.throwIfAborted();
    }
  } catch (error) {
    stopTask(taskId, 'session');
    await task.settled;
    tasks.delete(taskId);
    task.parent.publish();
    throw error;
  }
  if (task.outcome) {
    tasks.delete(taskId);
    task.parent.publish();
    return { kind: 'foreground', outcome: task.outcome };
  }
  if (!task.started) {
    stopTask(taskId, 'session');
    await task.settled;
    tasks.delete(taskId);
    task.parent.publish();
    return {
      kind: 'foreground',
      outcome: { status: 'failed', timedOut: true, error: 'Timed out during command preparation.' },
    };
  }
  task.attached = false;
  task.cursor = task.log ? statSync(task.log).size : 0;
  recordStarted(task);
  return { kind: 'promoted', taskId };
}

function ownTask(parentId: string, id: string): BackgroundTask {
  const task = tasks.get(id);
  if (task?.parent.id !== parentId) throw new Error(`No such background task: ${id}`);
  return task;
}

const ownTaskOrUndefined = (parentId: string, id: string) => {
  const task = tasks.get(id);
  return task?.parent.id === parentId ? task : undefined;
};

const storedStatusText = (task: StoredTask) =>
  task.status === 'running'
    ? 'running'
    : statusText({
        status: task.status,
        ...(task.exitCode !== null && { exitCode: task.exitCode }),
        ...(task.error && { error: task.error }),
      });

const text = (value: string, truncated = false) => ({
  content: [{ type: 'text' as const, text: value }],
  details: truncated ? { truncated } : undefined,
});

export function taskControls(parent: TaskParent): ToolDefinition[] {
  return [
    taskList(
      parent,
      (taskId) =>
        [...tasks.values()]
          .filter(
            (task) => task.parent.id === parent.id && (taskId === undefined || task.id === taskId),
          )
          .map((task) => ({
            taskId: task.id,
            state: task.status,
            ...(task.outcome?.errorCode && { errorCode: task.outcome.errorCode }),
            ...(task.outcome?.timedOut && { timedOut: true }),
            startedAt: task.startedAt,
            ...(task.outcome?.exitCode != null && { exitCode: task.outcome.exitCode }),
            ...(task.finishedAt != null && { finishedAt: task.finishedAt }),
            kind: task.kind,
            label: task.label,
            notified: task.completion?.notified ?? false,
            collected: task.collected ?? false,
            ...(task.log
              ? { full_output_path: task.log, output_truncated: task.outputTruncated ?? false }
              : {}),
            status: task.outcome
              ? statusText(task.outcome)
              : task.stoppedBy
                ? 'stopping'
                : 'running',
          })),
      storedStatusText,
    ),
    {
      name: 'task_output',
      label: 'task_output',
      description:
        'Read a background command log or subagent report. Command output continues from the previous read. Reports start at byte zero. Use nextOffset for more bytes or pass full_output_path to read or grep. Normal reads of completed results set collected and suppress pending notifications. query and tail are read-only inspections that preserve the cursor and notifications. A missing log sets outputUnavailable and leaves notifications intact. notified reports delivery. Set wait for a bounded wait on a live task. Timeout leaves it running and uncollected. Completion otherwise sends a notification, so polling is unnecessary.',
      parameters: {
        type: 'object',
        properties: {
          format: {
            type: 'string',
            enum: ['text', 'json'],
            description:
              'Default text. json returns status, collected, notified, reply or output, byte offset, nextOffset, size, hasMore and output_truncated.',
          },
          limit: {
            type: 'integer',
            minimum: 4,
            maximum: taskPageBytes,
            description:
              'Command log or subagent report page size in bytes. Defaults to 51200. Use nextOffset to continue on a character boundary.',
          },
          taskId: { type: 'string' },
          offset: {
            type: 'integer',
            minimum: 0,
            description: 'Starting byte for a forward read or query. Exclusive end byte for tail.',
          },
          query: {
            type: 'string',
            minLength: 1,
            maxLength: 256,
            description:
              'Case-sensitive literal, starting at offset or zero. The page begins at the match. Repeat with nextMatchOffset as offset for the next non-overlapping hit. matched=false means no hit. Use resumeOffset after more log data arrives. Incompatible with tail.',
          },
          tail: {
            type: 'boolean',
            description:
              'Read backward from the end or offset. Use previousOffset as offset for earlier bytes. Incompatible with query.',
          },
          wait: {
            type: 'boolean',
            description: 'Wait for completion. A timed-out wait leaves the task running.',
          },
          timeout: {
            type: 'number',
            exclusiveMinimum: 0,
            description: 'Wait in seconds; default 30, capped at 600.',
          },
        },
        required: ['taskId'],
      } as ToolDefinition['parameters'],
      async execute(
        _id,
        params: {
          taskId: string;
          offset?: number;
          query?: string;
          tail?: boolean;
          wait?: boolean;
          timeout?: number;
          format?: 'text' | 'json';
          limit?: number;
        },
        signal,
        _update,
        context,
      ) {
        if (params.query !== undefined && params.tail)
          throw new Error('Choose either query or tail for task_output.');
        const page = { ...params, signal, window: context?.model?.contextWindow };
        const timeoutMs = clampTimeout(params.timeout, 30, 600) * 1000;
        const task = ownTaskOrUndefined(parent.id, params.taskId);
        if (!task) {
          const stored = parent.readTaskRecord?.(params.taskId);
          if (!stored) throw new Error(`No such background task: ${params.taskId}`);
          return readTaskOutput(
            {
              ...stored,
              taskId: stored.id,
              statusText: storedStatusText(stored),
              log: stored.full_output_path,
            },
            page,
            (state) => parent.recordState?.(stored.id, state),
          );
        }
        let waitTimedOut = false;
        if (params.wait) {
          using limit = deadline(signal, timeoutMs, 'TASK_WAIT_TIMEOUT');
          await waitTask(task, limit);
          waitTimedOut = Boolean(timeoutOf(limit.signal, 'TASK_WAIT_TIMEOUT')) && !task.outcome;
        }
        try {
          const status = task.outcome?.status ?? (task.stoppedBy ? 'stopping' : 'running');
          return await readTaskOutput(
            {
              ...task.outcome,
              taskId: task.id,
              status,
              statusText: task.outcome ? statusText(task.outcome) : status,
              waitTimedOut,
              kind: task.kind,
              startedAt: task.startedAt,
              finishedAt: task.finishedAt,
              notified: task.completion?.notified ?? false,
              collected: task.collected ?? false,
              log: task.log,
              cursor: task.cursor,
              outputTruncated: task.outputTruncated,
              progress: task.progress?.snapshot(),
            },
            page,
            (state) => {
              task.parent.recordState?.(task.id, state);
              if (state.cursor !== undefined) task.cursor = state.cursor;
              if (state.collected) {
                task.collected = true;
                if (task.completion) task.completion.collected = true;
              }
            },
          );
        } finally {
          if (task.notifyUnread) {
            afterTaskReads(task.notifyUnread);
            delete task.notifyUnread;
          }
        }
      },
    },
    {
      name: 'task_stop',
      label: 'task_stop',
      description:
        'Request cancellation of a background task. It remains stopping until its work exits.',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
      } as ToolDefinition['parameters'],
      async execute(_id, params: { taskId: string }) {
        const task = ownTaskOrUndefined(parent.id, params.taskId);
        if (!task) {
          const stored = parent.readTaskRecord?.(params.taskId);
          if (!stored) throw new Error(`No such background task: ${params.taskId}`);
          if (stored.status === 'running')
            return text(
              'This task is no longer tracked by this process, so it cannot be stopped here.',
            );
          return text(`The task has already finished: ${storedStatusText(stored)}`);
        }
        if (task.status !== 'running')
          return text(`The task has already finished: ${statusText(task.outcome!)}`);
        stopTask(task.id, 'model');
        return text(
          'Stop requested. The task is stopping; collect its final status with task_output.',
        );
      },
    },
  ];
}
