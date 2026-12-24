import type { RendererErrorReport } from '../../preload/api';

const clip = (value: string, limit: number) => value.slice(0, limit);

function describe(error: unknown) {
  if (!(error instanceof Error)) return { name: typeof error, message: clip(String(error), 4096) };
  const { name, message, stack } = error;
  return {
    name: clip(name, 256),
    message: clip(message, 4096),
    ...(stack && { stack: clip(stack, 16_384) }),
  };
}

export function reportRendererError(
  source: RendererErrorReport['source'],
  error: unknown,
  componentStack?: string | null,
) {
  window.nisyro?.window.reportError({
    source,
    ...describe(error),
    ...(componentStack && { componentStack: clip(componentStack, 4096) }),
  });
}

export function installErrorReports() {
  window.addEventListener('error', ({ error, message }) => {
    if (message.startsWith('ResizeObserver loop')) return;
    reportRendererError('error', error ?? message);
  });
  window.addEventListener('unhandledrejection', ({ reason }) =>
    reportRendererError('unhandledrejection', reason),
  );
}
