// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  installErrorReports,
  reportRendererError,
} from '../../../../src/app/renderer/shell/error-reports';

const reportError = vi.fn();
afterEach(() => {
  reportError.mockClear();
  Reflect.deleteProperty(window, 'nisyro');
});

it('sends bounded reports for errors and rejections, and nothing without the desktop bridge', () => {
  expect(() => reportRendererError('error', new Error('no bridge'))).not.toThrow();
  Object.assign(window, { nisyro: { window: { reportError } } });
  installErrorReports();
  const failure = new TypeError('m'.repeat(5000));
  window.dispatchEvent(new ErrorEvent('error', { error: failure, message: failure.message }));
  window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop limit exceeded' }));
  window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'plain' }));
  expect(reportError.mock.calls).toEqual([
    [expect.objectContaining({ source: 'error', name: 'TypeError', message: 'm'.repeat(4096) })],
    [{ source: 'unhandledrejection', name: 'string', message: 'plain' }],
  ]);
});
