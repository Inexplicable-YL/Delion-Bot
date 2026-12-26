import { app } from 'electron';
import { join } from 'node:path';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { defineModule } from '../../app/module';
import { hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { t } from '../../core/protocol/i18n';
import { telemetryContract, type Change, type Status } from './contract';
import { capacity, destination, disabled, type UsageEvent } from './main/events';

let worker: Worker | undefined;
let recordSession: ((event: UsageEvent) => void) | undefined;

export function recordTurnResult(value: 'completed' | 'failed') {
  recordSession?.({ name: 'turn_result', value });
}

let serial = 0;
const requests = new Map<
  number,
  { resolve: (status: Status) => void; reject: (error: Error) => void }
>();

function unavailable() {
  return new Error(t('telemetry.unavailable'));
}

function request(change?: Change): Promise<Status> {
  return new Promise((resolve, reject) => {
    if (!worker) throw unavailable();
    const id = ++serial;
    worker.postMessage({ id, change });
    requests.set(id, { resolve, reject });
  });
}

function start() {
  const path = join(hostPorts().paths.userData(), 'telemetry.db');
  try {
    worker = new Worker(join(__dirname, 'telemetry-worker.cjs'), {
      workerData: { path, reset: process.argv.includes('--reset-telemetry-id') },
      env: SHARE_ENV,
    });
  } catch {
    return;
  }
  const current = worker;
  const url = destination(process.env.NISYRO_TELEMETRY_URL);
  let pending = 0;
  let waiting: NodeJS.Timeout | undefined;
  let resuming = false;
  function resumeQuit() {
    if (!waiting) return;
    clearTimeout(waiting);
    waiting = undefined;
    resuming = true;
    app.quit();
  }
  function beforeQuit(event: Electron.Event) {
    if (resuming) {
      resuming = false;
      return;
    }
    if (event.defaultPrevented || (!pending && !requests.size)) return;
    event.preventDefault();
    waiting ??= setTimeout(resumeQuit, 1500);
  }
  function disconnect() {
    if (worker !== current) return;
    worker = undefined;
    recordSession = undefined;
    for (const pending of requests.values()) pending.reject(unavailable());
    requests.clear();
    pending = 0;
    resumeQuit();
  }
  current.on('error', disconnect);
  current.on('exit', disconnect);
  current.on('message', (reply: 'recorded' | { id: number; status: Status }) => {
    if (worker !== current) return;
    if (reply === 'recorded') pending--;
    else {
      recordSession = reply.status.full && !reply.status.blocked ? record : undefined;
      requests.get(reply.id)?.resolve(reply.status);
      requests.delete(reply.id);
    }
    if (!pending && !requests.size) resumeQuit();
  });
  current.unref();
  const record = (event: UsageEvent) => {
    if (!worker || !url || disabled(process.env) || pending >= capacity) return;
    worker.postMessage({ event });
    pending++;
  };
  const activate = () => record({ name: 'app_open', value: 'activate' });
  const gone = (
    _event: Electron.Event,
    _contents: Electron.WebContents,
    { reason }: Electron.RenderProcessGoneDetails,
  ) => {
    if (reason !== 'clean-exit')
      record({
        name: 'renderer_exit',
        value: reason === 'crashed' || reason === 'oom' ? reason : 'other',
      });
  };
  app.on('activate', activate);
  app.on('render-process-gone', gone);
  app.on('before-quit', beforeQuit);
  record({ name: 'app_open', value: 'launch' });
  const elapsed = process.uptime();
  record({
    name: 'startup',
    value: elapsed < 2 ? 'under_2s' : elapsed <= 5 ? '2_to_5s' : 'over_5s',
  });
  return () => {
    app.off('activate', activate);
    app.off('render-process-gone', gone);
    app.off('before-quit', beforeQuit);
    clearTimeout(waiting);
    waiting = undefined;
    current.postMessage('close');
    disconnect();
  };
}

export const telemetryModule = defineModule({
  id: 'telemetry',
  start,
  ipc: implement(telemetryContract, { status: () => request(), change: request }),
});
