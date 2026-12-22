// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => {
  const procedures = new Map<string, (input: unknown) => Promise<unknown>>();
  window.nisyro = {
    platform: 'win32',
    bridge: {
      invoke: async (channel: string, input: unknown) =>
        procedures.get(channel)?.(input) ?? Promise.resolve(undefined),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.nisyro>;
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  bridge.procedures.clear();
  vi.unstubAllGlobals();
});

it.each([{ projects: [] }, { projects: [{ id: 'p1', name: 'demo' }] }])(
  'requires confirmation before removing a connection with $projects',
  async ({ projects }) => {
    const remove = vi.fn(async () => undefined);
    bridge.procedures.set('remotes:remove', remove);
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
            projects={projects}
          />
        </QueryClientProvider>,
      ),
    );
    await act(async () => button('删除连接').click());
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog).not.toBeNull();
    await act(async () => dialog.querySelector<HTMLButtonElement>('button')!.click());
    expect(remove).not.toHaveBeenCalled();
    await act(async () => button('删除连接').click());
    await act(async () => button('确认删除').click());
    expect(remove).toHaveBeenCalledExactlyOnceWith(connection.id);
    expect(onProjectsRemoved).toHaveBeenCalledTimes(1);
    expect(onRemoved).toHaveBeenCalledWith('c1');
  },
);

it('submits only the selected authentication fields when switching from a key to a password', async () => {
  const save = vi.fn(async () => connection);
  bridge.procedures.set('remotes:save', save);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectionForm
          initial={{ host: 'tester@host', keyPath: 'identity' }}
          onBack={() => {}}
          onOpenProject={() => {}}
          onSaved={() => {}}
        />
      </QueryClientProvider>,
    ),
  );
  const options = container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]');
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await act(async () => options[2]!.click());
  expect(submit.disabled).toBe(true);
  const field = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      ' secret ',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
    container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  });
  await act(async () => submit.click());
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      host: 'tester@host',
      keyPath: null,
      password: ' secret ',
      rememberPassword: false,
    }),
  );
  await act(async () => options[0]!.click());
  await act(async () => submit.click());
  expect(save).toHaveBeenLastCalledWith({
    id: null,
    host: 'tester@host',
    port: null,
    keyPath: null,
    label: undefined,
  });
});
