import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const graceMs = 1500;

export function stopCommand(child: ChildProcess) {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const terminate = (force: boolean) =>
      spawn(taskkill, [...(force ? ['/F'] : []), '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
    const force = () => {
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) return;
      terminate(true).once('error', () => child.kill());
    };
    const timer = setTimeout(force, graceMs);
    child.once('close', () => clearTimeout(timer));
    const request = terminate(false);
    request.once('error', force);
    request.once('exit', (code) => {
      if (code !== 0 && code !== null) force();
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    if (!child.kill('SIGTERM')) return;
    const fallback = setTimeout(() => child.kill('SIGKILL'), graceMs);
    child.once('exit', () => clearTimeout(fallback));
    return;
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      return;
    }
  }, graceMs);
  child.once('close', () => {
    try {
      process.kill(-pid, 0);
    } catch {
      clearTimeout(timer);
    }
  });
}
