import { formatWithOptions } from 'node:util';
import { CrashRecorder, installProcessGuards, type RunMarker } from './crash';
import { countDiagnostic, installLocalLog } from './health';
import { LocalLog } from './log';
import { diagnosticsPaths, type DiagnosticsPaths } from './paths';
import { errorCode, Redactor } from './redact';

export interface MigrationStatus {
  applied: number;
  expected: number;
  missing: string[];
  unknown: string[];
  lastAppliedAt: string | null;
}

export interface DiagnosticsHost {
  version: string;
  versions: Record<string, string>;
  migrations: () => MigrationStatus;
}

export interface DiagnosticsRuntime {
  paths: DiagnosticsPaths;
  host: DiagnosticsHost;
  log: LocalLog;
  crashes: CrashRecorder;
  startedAt: number;
  previous: RunMarker | undefined;
  stop(): void;
}

interface StartOptions {
  userData: string;
  host: DiagnosticsHost;
  target?: Pick<NodeJS.Process, 'on' | 'off'>;
  output?: Pick<Console, 'error' | 'warn'>;
}

let runtime: DiagnosticsRuntime | undefined;

export function diagnosticsRuntime(): DiagnosticsRuntime | undefined {
  return runtime;
}

const consoleRedactor = new Redactor({ limits: { depth: 3, items: 16, keys: 32, text: 1024 } });

function consoleFields(values: unknown[]) {
  const error = values.find((value) => value instanceof Error);
  const message = formatWithOptions(
    { depth: 2, breakLength: Infinity, maxStringLength: 1024, maxArrayLength: 16 },
    ...values
      .filter((value) => value !== error)
      .map((value) =>
        typeof value === 'object' && value !== null ? consoleRedactor.value(value) : value,
      ),
  );
  return { ...(message && { message }), ...(error !== undefined && { error }) };
}

function recordConsole(output: Pick<Console, 'error' | 'warn'>, log: LocalLog): () => void {
  const { error, warn } = output;
  let writing = false;
  const record = (level: 'error' | 'warn', values: unknown[]) => {
    if (writing) return;
    writing = true;
    try {
      log.write(level, 'console', level, consoleFields(values));
    } catch (error) {
      countDiagnostic('dropped', 'log', 1, errorCode(error));
    } finally {
      writing = false;
    }
  };
  output.error = (...values: unknown[]) => {
    error.apply(output, values);
    record('error', values);
  };
  output.warn = (...values: unknown[]) => {
    warn.apply(output, values);
    record('warn', values);
  };
  return () => {
    output.error = error;
    output.warn = warn;
  };
}

export function startDiagnostics(options: StartOptions): DiagnosticsRuntime {
  runtime?.stop();
  const { host, userData, target = process, output = console } = options;
  const paths = diagnosticsPaths(userData);
  const log = new LocalLog({
    directory: paths.log,
    report: (kind, amount, code) => countDiagnostic(kind, 'log', amount, code),
  });
  const crashes = new CrashRecorder({
    directory: paths.crashes,
    marker: paths.marker,
    log,
    version: host.version,
    report: (code) => countDiagnostic('write-failure', 'crash_records', 1, code),
  });
  installLocalLog(log);
  const restoreConsole = recordConsole(output, log);
  const removeGuards = installProcessGuards(target, crashes);
  log.write('info', 'app', 'start', { data: { version: host.version, ...host.versions } });
  const previous = crashes.begin();
  const current: DiagnosticsRuntime = {
    paths,
    host,
    log,
    crashes,
    startedAt: Date.now(),
    previous,
    stop() {
      if (runtime !== current) return;
      runtime = undefined;
      log.write('info', 'app', 'stop');
      crashes.end();
      removeGuards();
      restoreConsole();
      log.close();
      installLocalLog(undefined);
    },
  };
  runtime = current;
  return current;
}
