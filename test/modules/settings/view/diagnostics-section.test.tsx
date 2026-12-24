// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiagnosticsHealth } from '../../../../src/core/protocol/diagnostics';

const { invoke } = vi.hoisted(() => {
  const invoke = vi.fn();
  Object.assign(window, { nisyro: { bridge: { invoke, subscribe: () => () => {} } } });
  return { invoke };
});
import { DiagnosticsSection } from '../../../../src/modules/settings/view/DiagnosticsSection';

const health: DiagnosticsHealth = {
  status: 'warning',
  checkedAt: 0,
  deep: false,
  database: { status: 'ok', bytes: 2048, walBytes: 0, checked: true, problems: [] },
  migrations: {
    status: 'ok',
    applied: 4,
    expected: 4,
    missing: [],
    unknown: [],
    lastAppliedAt: null,
  },
  writes: {
    status: 'warning',
    pending: 0,
    failures: 2,
    dropped: 1,
    corrupt: 0,
    repaired: 0,
    truncated: 0,
    lastFailureAt: null,
  },
  log: {
    status: 'ok',
    enabled: true,
    files: 1,
    bytes: 10,
    limitBytes: 100,
    pending: 0,
    failures: 0,
  },
  crashes: { status: 'ok', total: 0, corrupt: 0, uncleanExit: false, recent: [] },
  sessions: {
    status: 'ok',
    total: 1,
    checked: 1,
    ok: 1,
    interrupted: 0,
    repaired: 0,
    damaged: 0,
    unreadable: 0,
    missing: 0,
    skipped: 0,
  },
  storage: { status: 'ok', freeBytes: null, areas: [] },
  tables: [],
  counters: [
    {
      kind: 'write-failure',
      area: 'tool_audit',
      count: 2,
      lastAt: '2026-12-24T00:00:00.000Z',
      lastCode: 'SQLITE_FULL',
    },
  ],
  lastSweep: null,
};
const bundle = {
  name: 'nisyro-diagnostics-20261224-101112-aabbccdd.zip',
  bytes: 1024,
  createdAt: 0,
};
let root: Root;
let host: HTMLElement;

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(({ textContent }) => textContent === name)!;
const calls = (channel: string) =>
  invoke.mock.calls.filter(([name]) => name === `settings:${channel}`).map(([, input]) => input);

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string) => {
    switch (channel) {
      case 'settings:diagnosticsHealth':
        return health;
      case 'settings:diagnosticsRetention':
        return { logDays: 5, logMegabytes: 64, recordDays: 30, taskDays: 30, artifactDays: 30 };
      case 'settings:diagnosticBundles':
        return [bundle];
      case 'settings:createDiagnosticBundle':
        return { ...bundle, files: 6, redactions: 1, omitted: 0, sha256: '' };
      default:
        return undefined;
    }
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <DiagnosticsSection />
      </QueryClientProvider>,
    ),
  );
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('先做快速检查，用户要求时才做完整检查，并能看到失败位置和原因', async () => {
  expect(calls('diagnosticsHealth')).toEqual([{}]);
  expect(host.textContent).toContain('tool_audit 2 (SQLITE_FULL)');
  await act(async () => button('完整检查').click());
  await settle();
  expect(calls('diagnosticsHealth').at(-1)).toEqual({ deep: true });
});

it('只在用户点击后生成诊断包，且可以单独删除', async () => {
  expect(calls('createDiagnosticBundle')).toEqual([]);
  await act(async () => button('生成').click());
  await settle();
  expect(calls('createDiagnosticBundle')).toEqual([{ level: 'standard' }]);
  await act(async () => button('删除').click());
  await settle();
  expect(calls('deleteDiagnosticBundle')).toEqual([bundle.name]);
});

it('保留不在预设中的已存数值', () => {
  const trigger = [...host.querySelectorAll('[role="combobox"]')].find(
    (item) => item.getAttribute('aria-label') === '日志',
  );
  expect(trigger?.textContent).toBe('5 天');
});
