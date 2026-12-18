import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { stopCommand } from '../../../../src/core/agent/sandbox/stop-command';

it.each(process.platform === 'win32' ? [false] : [true, false])(
  'stops a running command with bounded cleanup (cooperates=%s)',
  async (cooperates) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM',()=>{" +
          (cooperates ? 'process.exit(42)' : '') +
          "});setInterval(()=>{},1000);process.stdout.write('ready');",
      ],
      { detached: process.platform !== 'win32', windowsHide: true },
    );
    const signal = AbortSignal.timeout(6000);
    try {
      await once(child.stdout, 'data', { signal });
      const closed = once(child, 'close', { signal });
      stopCommand(child);
      const [code, reason] = await closed;
      if (process.platform === 'win32') expect(code).not.toBeNull();
      else if (cooperates) expect(code).toBe(42);
      else expect(reason).toBe('SIGKILL');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  },
  8000,
);
