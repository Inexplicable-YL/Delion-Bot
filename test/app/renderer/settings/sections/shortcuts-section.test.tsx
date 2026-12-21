// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NisyroApi } from '../../../../../src/app/preload/api';

const { invoke } = vi.hoisted(() => {
  const invoke = vi.fn();
  window.nisyro = { bridge: { invoke, subscribe: () => () => {} } } as unknown as NonNullable<
    typeof window.nisyro
  >;
  return { invoke };
});
import { defaultKeybindings } from '../../../../../src/modules/settings/contract';
import { useShortcuts } from '../../../../../src/app/renderer/shell/shortcuts';
import { ShortcutsSection } from '../../../../../src/app/renderer/settings/sections/ShortcutsSection';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invoke.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  useShortcuts.setState({ bindings: defaultKeybindings() });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.nisyro;
  vi.unstubAllGlobals();
});

it('修改任一发送快捷键时，另一个键自动切换到相反操作', async () => {
  await act(async () => root.render(<ShortcutsSection />));
  const actions = (key: string) =>
    container.querySelectorAll<HTMLButtonElement>(`[aria-label="${key} 发送方式"] button`);
  const selected = (key: string) =>
    [...actions(key)].findIndex((button) => button.getAttribute('aria-pressed') === 'true');
  expect([selected('Enter'), selected('Ctrl+Enter')]).toEqual([0, 1]);
  await act(async () => actions('Enter')[1]!.click());
  expect([selected('Enter'), selected('Ctrl+Enter')]).toEqual([1, 0]);
  await act(async () => actions('Ctrl+Enter')[1]!.click());
  expect([selected('Enter'), selected('Ctrl+Enter')]).toEqual([0, 1]);
});

it('清除快捷键后可单独恢复默认绑定', async () => {
  vi.stubGlobal('nisyro', { bridge: { invoke } });
  invoke.mockImplementation(async (_channel: string, patch: unknown) => patch);
  await act(async () => root.render(<ShortcutsSection />));
  const click = async (label: string) => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click(),
    );
  };
  await click('清除「全局搜索」的快捷键');
  expect(useShortcuts.getState().bindings['global-search']).toBeNull();
  await click('恢复「全局搜索」的默认快捷键');
  expect(useShortcuts.getState().bindings['global-search']).toBe('Mod+K');
});

it('rejects a digit-family recording that conflicts at other digits', async () => {
  const writes: unknown[] = [];
  invoke.mockImplementation(async (channel: string, patch: unknown) => {
    if (channel !== 'settings:setKeybindings') return undefined;
    writes.push(patch);
    return patch;
  });
  window.nisyro = {} as unknown as NisyroApi;
  await act(async () => root.render(<ShortcutsSection />));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="修改「聚焦工作组」的快捷键"]')!
      .click(),
  );
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '4', code: 'Digit4', ctrlKey: true, bubbles: true }),
    ),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(writes).toEqual([]);
  expect(useShortcuts.getState().bindings['focus-group']).toBe('Alt+1');
});

it('rejects restoring a default shortcut that another action now uses', async () => {
  useShortcuts.setState({
    bindings: { ...defaultKeybindings(), 'global-search': 'Mod+P', 'import-files': 'Mod+K' },
  });
  await act(async () => root.render(<ShortcutsSection />));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="恢复「全局搜索」的默认快捷键"]')!
      .click(),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(useShortcuts.getState().bindings['global-search']).toBe('Mod+P');
});
