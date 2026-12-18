import { runWithDeadline, timeoutOf } from '../tools/timeout';
import type { BashRunner, CommandLimits, TaskOutcome } from './tasks';

const MIB = 1024 * 1024;

export async function runWithBackgroundLimit(
  signal: AbortSignal,
  backgroundTimeout: number,
  execute: (signal: AbortSignal) => Promise<TaskOutcome>,
): Promise<TaskOutcome> {
  return runWithDeadline(
    signal,
    backgroundTimeout * 60_000,
    'BACKGROUND_RUNTIME_LIMIT',
    async (runtime) => {
      try {
        const outcome = await execute(runtime);
        if (!timeoutOf(runtime, 'BACKGROUND_RUNTIME_LIMIT')) return outcome;
      } catch (error) {
        if (!runtime.aborted) throw error;
        if (!timeoutOf(runtime, 'BACKGROUND_RUNTIME_LIMIT')) return { status: 'stopped' };
      }
      return {
        status: 'failed',
        timedOut: true,
        errorCode: 'BACKGROUND_RUNTIME_LIMIT',
        error: `The command reached the ${backgroundTimeout}-minute limit for background commands and was stopped. Do not restart it unchanged; split the work or make it finish sooner.`,
      };
    },
  );
}

export function fuseOutput(
  run: BashRunner,
  { outputRateLimit, outputLimit }: CommandLimits,
): BashRunner {
  return async (command, options) => {
    const fuse = new AbortController();
    let written = 0;
    let second = Date.now();
    let recent = 0;
    let reason: string | undefined;
    const blown = (): TaskOutcome | undefined =>
      reason && !options.signal.aborted
        ? {
            status: 'failed',
            errorCode: 'COMMAND_OUTPUT_LIMIT',
            error: `The command wrote ${reason} and was stopped with its child processes. Do not retry unchanged; reduce the output or redirect it to a file.`,
          }
        : undefined;
    try {
      const outcome = await run(command, {
        ...options,
        signal: AbortSignal.any([options.signal, fuse.signal]),
        onData(chunk) {
          written += chunk.length;
          const now = Date.now();
          if (now - second >= 1000) {
            second = now;
            recent = 0;
          }
          recent += chunk.length;
          reason ??=
            written > outputLimit * MIB
              ? `more than ${outputLimit} MiB of output`
              : recent > outputRateLimit * MIB
                ? `more than ${outputRateLimit} MiB of output within one second`
                : undefined;
          if (reason) fuse.abort();
          options.onData(chunk);
        },
      });
      return blown() ?? outcome;
    } catch (error) {
      const outcome = blown();
      if (outcome) return outcome;
      throw error;
    }
  };
}
