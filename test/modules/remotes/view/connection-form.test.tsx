// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => {
  const procedures = new Map<string, (input: unknown) => Promise<unknown>>();
  window.delionBot = {
    platform: 'win32',
    bridge: {
      invoke: async (channel: string, input: unknown) =>
        procedures.get(channel)?.(input) ?? Promise.resolve(undefined),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  return { procedures };
});

import { ConnectionForm } from '../../../../src/modules/remotes/view/ConnectionForm';

const connection = {
  id: 'c1',
  label: 'gpu-box',
  host: 'gpu-box',
  port: null,
  keyPath: null,
  createdAt: '2026-01-01T00:00:00Z',
};

let container: HTMLDivElement;
let root: Root;

function button(text: string): HTMLButtonElement {
  const element = [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!element) throw new Error(`Missing button: ${text}`);
  return element;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  bridge.procedures.set('remotes:remove', async () => undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  bridge.procedures.clear();
  vi.unstubAllGlobals();
});

it('连接名下没有已知项目时也刷新并清理工作区', async () => {
  const onProjectsRemoved = vi.fn(async () => {});
  const onRemoved = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectionForm
          connection={connection}
          onBack={() => {}}
          onOpenProject={() => {}}
          onProjectsRemoved={onProjectsRemoved}
          onRemoved={onRemoved}
          onSaved={() => {}}
          projects={[]}
        />
      </QueryClientProvider>,
    ),
  );
  await act(async () => button('删除连接').click());
  await act(async () => button('确认删除').click());
  expect(onProjectsRemoved).toHaveBeenCalledTimes(1);
  expect(onRemoved).toHaveBeenCalledWith('c1');
});
