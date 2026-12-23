import { hookInputLimit } from './stdin';
import type { HookTrace } from '../../protocol/hook-audit';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { prepareInvocation } from './invocation';
import type { HookRule } from '../../protocol/hook-preferences';
import { stopCommand } from '../sandbox/stop-command';
import type { FileHook } from './config';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface Waiter {
  start: () => void;
}
class ProcessPool {
  private running = 0;
  private readonly queue = new Set<Waiter>();

  private async acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.running < 8) {
      this.running++;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        this.queue.delete(waiter);
        reject(signal.reason);
      };
      const waiter = {
        start() {
          signal.removeEventListener('abort', cancel);
          resolve();
        },
      };
      this.queue.add(waiter);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  async execute<T>(signal: AbortSignal, work: () => Promise<T>) {
    await this.acquire(signal);
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = this.queue.values().next().value;
      if (next) {
        this.queue.delete(next);
        next.start();
      } else this.running--;
    }
  }
}
const processes = new ProcessPool();

function runChild(
  file: string,
  args: string[],
  cwd: string,
  input: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  trace?: HookTrace,
) {
  signal.throwIfAborted();
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(file, args, {
      env,
      cwd,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    let outputBytes = 0;
    let failure: Error | undefined;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    function stop(error: Error) {
      if (failure) return;
      failure = error;
      if (trace) trace.processKilled = true;
      stopCommand(child);
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }
    function append(chunks: Buffer[], data: Buffer) {
      outputBytes += data.byteLength;
      if (trace) {
        const key = chunks === stdout ? 'stdoutBytes' : 'stderrBytes';
        trace[key] = (trace[key] ?? 0) + data.byteLength;
      }
      if (outputBytes > 1024 * 1024) stop(new Error('HOOK_OUTPUT_LIMIT'));
      else chunks.push(data);
    }
    child.stdout.on('data', (chunk: Buffer) => append(stdout, chunk));
    child.stderr.on('data', (chunk: Buffer) => append(stderr, chunk));
    child.stdout.on('error', stop);
    child.stderr.on('error', stop);
    child.once('error', (error: NodeJS.ErrnoException) => {
      failure ??= new Error(error.code ?? 'HOOK_PROCESS_ERROR');
    });
    child.once('close', (code, termination) => {
      if (trace && termination) trace.termination = termination;
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else
        resolve({
          code: code ?? -1,
          stdout: stripVTControlCharacters(Buffer.concat(stdout).toString('utf8')).trim(),
          stderr: stripVTControlCharacters(Buffer.concat(stderr).toString('utf8')).trim(),
        });
    });
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') stop(error);
    });
    child.stdin.end(input + '\n');
  });
}

export async function executeHook(
  rule: HookRule | FileHook,
  cwd: string,
  input: string,
  signal?: AbortSignal,
  effort?: string,
  trace?: HookTrace,
) {
  const size = Buffer.byteLength(input);
  if (trace) trace.inputBytes = size;
  if (size > hookInputLimit) throw new Error('HOOK_INPUT_LIMIT');
  const timeout = AbortSignal.timeout(rule.timeout * 1000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const queuedAt = Date.now();
  if (trace) trace.stage = 'queue';
  try {
    return await processes.execute(deadline, async () => {
      if (trace) {
        trace.queueMs = Date.now() - queuedAt;
        trace.stage = 'prepare';
      }
      const { file, args, env } = await prepareInvocation(rule, cwd, effort);
      deadline.throwIfAborted();
      await mkdir(env.NISYRO_HOOKS_DATA!, { recursive: true, mode: 0o700 });
      if (trace) trace.stage = 'execute';
      const startedAt = Date.now();
      try {
        const result = await runChild(file, args, cwd, input, deadline, env, trace);
        return result;
      } finally {
        if (trace) trace.executionMs = Date.now() - startedAt;
      }
    });
  } catch (error) {
    if (deadline.aborted)
      throw new Error(deadline.reason?.name === 'TimeoutError' ? 'HOOK_TIMEOUT' : 'HOOK_CANCELLED');
    throw error;
  }
}
