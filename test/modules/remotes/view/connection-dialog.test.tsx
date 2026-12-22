// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => {
  const procedures = new Map<string, (input: unknown) => Promise<unknown>>();
  const nisyro = {
    platform: 'win32',
    bridge: {
      invoke: async (channel: string, input: unknown) =>
        procedures.get(channel)?.(input) ?? Promise.resolve(undefined),
      subscribe: () => () => {},
    },
  };
  vi.stubGlobal('nisyro', nisyro);
  return { procedures, nisyro };
});

import type { RemoteConnection } from '../../../../src/modules/remotes/contract';
import { ConnectionDialog } from '../../../../src/modules/remotes/view/ConnectionDialog';

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

const flush = () =>
  act(async () => {
    for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
  });

function button(text: string): HTMLButtonElement {
  const element = [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!element) throw new Error(`Missing button: ${text}`);
  return element;
}

beforeEach(() => {
  vi.stubGlobal('nisyro', bridge.nisyro);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Element.prototype.scrollIntoView ??= () => {};
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  bridge.procedures.clear();
  vi.unstubAllGlobals();
});

async function render(connection?: RemoteConnection) {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ConnectionDialog
          connection={connection}
          onClose={onClose}
          onProjectsRemoved={() => {}}
          projects={[]}
        />
      </QueryClientProvider>,
    ),
  );
  await flush();
  return onClose;
}

it('lists detected ~/.ssh/config hosts and saves the chosen one', async () => {
  const save = vi.fn(async () => ({
    id: 'c1',
    label: 'github.com',
    host: 'github.com',
    port: null,
    keyPath: null,
    createdAt: '2026-01-01T00:00:00Z',
  }));
  bridge.procedures.set('remotes:configHosts', async () => [
    { alias: 'github.com', hostName: 'ssh.github.com', user: 'git', port: 443 },
  ]);
  const retry = vi.fn(async () => undefined);
  bridge.procedures.set('remotes:retry', retry);
  bridge.procedures.set('remotes:save', save);
  const onClose = await render();

  expect(document.body.textContent).toContain('github.com');
  expect(document.body.textContent).toContain('git@ssh.github.com:443');
  await act(async () => button('添加').click());
  await flush();
  expect(save).toHaveBeenCalledWith({
    label: 'github.com',
    host: 'github.com',
    port: null,
    keyPath: null,
  });
  expect(retry).toHaveBeenCalledExactlyOnceWith('c1');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('opens the manual connection form when adding manually', async () => {
  bridge.procedures.set('remotes:configHosts', async () => []);
  await render();

  expect(document.body.textContent).toContain('没有在 ~/.ssh/config 中识别到主机');

  await act(async () => button('手动添加').click());
  await flush();
  expect(document.querySelector('[aria-label="SSH 目的地"]')).not.toBeNull();
});

it('starts connecting after saving an edited connection and closes without waiting', async () => {
  const connection = {
    id: 'c1',
    label: 'lab',
    host: 'lab',
    port: null,
    keyPath: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
  const retry = vi.fn(() => new Promise(() => {}));
  bridge.procedures.set('remotes:save', async () => connection);
  bridge.procedures.set('remotes:retry', retry);
  const onClose = await render(connection);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
  );
  await flush();
  expect(retry).toHaveBeenCalledExactlyOnceWith(connection.id);
  expect(onClose).toHaveBeenCalledTimes(1);
});
