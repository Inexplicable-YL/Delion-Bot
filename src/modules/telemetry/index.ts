import { app } from 'electron';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { join } from 'node:path';
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { defineModule } from '../../app/module';
import { hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { t } from '../../core/protocol/i18n';
import { telemetryContract, type Change, type Status } from './contract';
import {
  capacity,
  destination,
  disabled,
  type TurnTelemetry,
  type UsageEvent,
} from './main/events';
import { TurnTelemetryCollector } from './main/turn-collector';

const requestTimeoutMs = 5000;
const programChannel = 'nisyro.agent.program.execution';
const turnReportChannel = 'nisyro.agent.turn.report';

let worker: Worker | undefined;
let recordSession: ((event: UsageEvent) => void) | undefined;
let recordTurn: ((turn: TurnTelemetry) => void) | undefined;

export function recordTurnResult(value: 'completed' | 'failed') {
  recordSession?.({ name: 'turn_result', value });
}

let serial = 0;
const requests = new Map<
  number,
  {
    resolve: (status: Status) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

function unavailable() {
  return new Error(t('telemetry.unavailable'));
}

function settleReject(id: number) {
  const entry = requests.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  requests.delete(id);
  entry.reject(unavailable());
}

function request(change?: Change): Promise<Status> {
  return new Promise((resolve, reject) => {
    if (!worker) throw unavailable();
    const id = ++serial;
    const timer = setTimeout(() => {
      settleReject(id);
    }, requestTimeoutMs);
    timer.unref();
    requests.set(id, { resolve, reject, timer });
    try {
      worker.postMessage({ id, change });
    } catch (error) {
      void error;
      settleReject(id);
    }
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
  const collector = new TurnTelemetryCollector();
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
    recordTurn = undefined;
    collector.clear();
    for (const entry of requests.values()) {
      clearTimeout(entry.timer);
      entry.reject(unavailable());
    }
    requests.clear();
    pending = 0;
    resumeQuit();
  }
  const record = (event: UsageEvent) => {
    if (!worker || !url || disabled(process.env) || pending >= capacity) return;
    try {
      worker.postMessage({ event });
      pending++;
    } catch (error) {
      void error;
      disconnect();
    }
  };
  const sendTurn = (turn: TurnTelemetry) => {
    if (!worker || !url || disabled(process.env) || pending >= capacity) return;
    try {
      worker.postMessage({ turn });
      pending++;
    } catch (error) {
      void error;
      disconnect();
    }
  };
  current.on('error', disconnect);
  current.on('exit', disconnect);
  current.on(
    'message',
    (reply: 'recorded' | { id: number; status: Status } | { id: number; error: true }) => {
      if (worker !== current) return;
      if (reply === 'recorded') {
        if (pending > 0) pending--;
      } else if ('error' in reply) {
        settleReject(reply.id);
      } else {
        const allowFull = reply.status.full && !reply.status.blocked;
        recordSession = allowFull ? record : undefined;
        recordTurn = allowFull ? sendTurn : undefined;
        const entry = requests.get(reply.id);
        if (entry) {
          clearTimeout(entry.timer);
          requests.delete(reply.id);
          entry.resolve(reply.status);
        }
      }
      if (!pending && !requests.size) resumeQuit();
    },
  );
  current.unref();
  const onProgram = (message: unknown) => {
    if (!recordTurn) return;
    try {
      collector.recordProgram(message);
    } catch (error) {
      void error;
    }
  };
  const onTurnReport = (message: unknown) => {
    if (!recordTurn) return;
    try {
      const turn = collector.consumeTurnReport(message);
      if (turn) recordTurn(turn);
    } catch (error) {
      void error;
    }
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
  subscribe(programChannel, onProgram);
  subscribe(turnReportChannel, onTurnReport);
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
    unsubscribe(programChannel, onProgram);
    unsubscribe(turnReportChannel, onTurnReport);
    app.off('activate', activate);
    app.off('render-process-gone', gone);
    app.off('before-quit', beforeQuit);
    collector.clear();
    clearTimeout(waiting);
    waiting = undefined;
    try {
      current.postMessage('close');
    } catch (error) {
      void error;
    }
    disconnect();
  };
}

export const telemetryModule = defineModule({
  id: 'telemetry',
  start,
  ipc: implement(telemetryContract, { status: () => request(), change: request }),
});
