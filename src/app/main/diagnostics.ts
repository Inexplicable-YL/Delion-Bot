import { app, ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { countDiagnostic } from '../../core/data/diagnostics/health';
import { startDiagnostics, type DiagnosticsRuntime } from '../../core/data/diagnostics/runtime';
import { migrationStatus } from './database';

const maxRendererReports = 200;
const rendererError = z.object({
  source: z.enum(['error', 'unhandledrejection', 'boundary']),
  name: z.string().max(256),
  message: z.string().max(4096),
  stack: z.string().max(16_384).optional(),
  componentStack: z.string().max(4096).optional(),
});

function reportedError({ name, message, stack }: z.output<typeof rendererError>): Error {
  const error = new Error(message);
  error.name = name;
  error.stack = stack ?? `${name}: ${message}`;
  return error;
}

function watchContents(contents: WebContents, { log }: DiagnosticsRuntime) {
  contents.on('preload-error', (_event, _path, error) =>
    log.write('error', 'renderer', 'preload-error', { process: 'renderer', error }),
  );
  contents.on('unresponsive', () =>
    log.write('warn', 'renderer', 'unresponsive', { process: 'renderer' }),
  );
  contents.on('responsive', () =>
    log.write('info', 'renderer', 'responsive', { process: 'renderer' }),
  );
  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    log.write('error', 'renderer', 'load-failed', {
      process: 'renderer',
      message: description,
      data: { code },
    });
  });
}

export function startAppDiagnostics(): DiagnosticsRuntime {
  const { electron, chrome, node } = process.versions;
  const runtime = startDiagnostics({
    userData: app.getPath('userData'),
    host: {
      version: app.getVersion(),
      versions: { electron, chrome, node, platform: `${process.platform}-${process.arch}` },
      migrations: migrationStatus,
    },
  });
  const { crashes, log } = runtime;
  let reports = 0;
  app.on('web-contents-created', (_event, contents) => watchContents(contents, runtime));
  app.on('render-process-gone', (_event, contents, { reason, exitCode }) => {
    if (reason === 'clean-exit') return;
    crashes.record({
      kind: 'render-process-gone',
      process: 'renderer',
      details: { reason, exitCode, contents: contents.getType() },
    });
  });
  app.on('child-process-gone', (_event, { type, reason, exitCode, name, serviceName }) => {
    if (reason === 'clean-exit') return;
    crashes.record({
      kind: 'child-process-gone',
      process: 'child',
      details: { type, reason, exitCode, name, serviceName },
    });
  });
  ipcMain.on('window:renderer-error', (event, payload: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    if (++reports > maxRendererReports) {
      countDiagnostic('dropped', 'renderer_errors');
      return;
    }
    const parsed = rendererError.safeParse(payload);
    if (!parsed.success) {
      log.write('warn', 'renderer', 'invalid-error-report', { process: 'renderer' });
      return;
    }
    const { source, componentStack } = parsed.data;
    crashes.record({
      kind: 'renderer-error',
      process: 'renderer',
      error: reportedError(parsed.data),
      details: { source, ...(componentStack && { componentStack }) },
    });
  });
  return runtime;
}
