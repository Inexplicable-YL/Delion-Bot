// @vitest-environment jsdom
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  LlmProviderView,
  LlmSaveInput,
  LlmVerifyResult,
} from '../../../../src/core/protocol/llm';

const { api, bridge, invoke } = vi.hoisted(() => {
  const api: Record<string, (input: never) => unknown> = {};
  const invoke = vi.fn();
  const bridge = { invoke, subscribe: () => () => {} };
  window.nisyro = { bridge } as unknown as NonNullable<typeof window.nisyro>;
  return { api, bridge, invoke };
});
import { HooksSection } from '../../../../src/modules/settings/view/agent/HooksSection';
import { importedRules, planHookImport } from '../../../../src/core/protocol/hook-transfer';
import { LlmSection } from '../../../../src/modules/settings/view/agent/LlmSection';
import { GeneralSection } from '../../../../src/modules/settings/view/GeneralSection';
import { SettingsNav } from '../../../../src/modules/settings/view/SettingsNav';
import { dismissToast, toasts } from '../../../../src/ui/Toast';
import { getLocale, translate } from '../../../../src/core/protocol/i18n';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invoke.mockReset();
  invoke.mockImplementation(async (channel: string, input: never) => api[channel]!(input));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  for (const channel of Object.keys(api)) delete api[channel];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const toast of toasts()) dismissToast(toast.id);
  delete window.nisyro;
  vi.unstubAllGlobals();
});

it('登录项等待系统批准时保持关闭、说明原因，批准后可重试开启', async () => {
  const message = '请在 macOS「系统设置 › 通用 › 登录项」中允许 Nisyro，然后返回重试。';
  const setOpenAtLogin = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue(true);
  const routes: Record<string, (input: unknown) => unknown> = {
    'settings:openAtLogin': () => false,
    'settings:setOpenAtLogin': setOpenAtLogin,
    'settings:mailNotifications': () => true,
    'settings:taskNotifications': () => ({ failed: true, completed: false }),
  };
  invoke.mockImplementation(async (channel: string, input: unknown) => routes[channel]?.(input));
  window.nisyro = { platform: 'darwin' } as unknown as NonNullable<typeof window.nisyro>;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <GeneralSection />
      </QueryClientProvider>,
    ),
  );
  await settle();
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="开机自启动"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(toggle.disabled).toBe(false);
  expect(toasts()).toEqual([expect.objectContaining({ variant: 'error', description: message })]);
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(setOpenAtLogin).toHaveBeenNthCalledWith(1, true);
  expect(setOpenAtLogin).toHaveBeenNthCalledWith(2, true);
});

it('reviews a disabled command before enabling it and only toggles the selected rule', async () => {
  const command = importedRules(
    planHookImport(
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo review' }] }] },
      }),
      { windows: false },
    ),
    true,
  )[0]!;
  const notice = {
    ...command,
    id: crypto.randomUUID(),
    name: 'notice',
    action: 'notice' as const,
    enabled: true,
  };
  const chat = { ...notice, id: crypto.randomUUID(), scope: 'chat' as const };
  const settings = { enabled: true, rules: [command, notice, chat] };
  const save = vi.fn((input: unknown) => input);
  api['settings:setHooks'] = save;
  vi.stubGlobal('nisyro', { bridge });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['settings', 'hooks'], settings);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <HooksSection />
      </QueryClientProvider>,
    ),
  );
  const switches = container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
  await act(async () => switches[0]!.click());
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(save).not.toHaveBeenCalled();
  expect(switches[0]!.getAttribute('aria-checked')).toBe('false');
  await act(async () => switches[1]!.click());
  expect(save).toHaveBeenCalledWith({
    enabled: true,
    rules: [command, { ...notice, enabled: false }, chat],
  });
});

function button(text: string): HTMLButtonElement {
  const element = [...container.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!element) throw new Error(`Missing button: ${text}`);
  return element;
}

function stubLlm(handlers: Record<string, (input: never) => unknown>) {
  for (const [name, handler] of Object.entries(handlers)) api[`llm:${name}`] = handler;
  window.nisyro = { bridge } as unknown as NonNullable<typeof window.nisyro>;
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function renderLlm() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <LlmSection />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('设置搜索能从同一分区分别定位 PTC 总开关和脚本子项', async () => {
  const navigate = vi.fn();
  await act(async () => root.render(<SettingsNav value="general" onSectionChange={navigate} />));
  const search = container.querySelector<HTMLInputElement>('[role="searchbox"]')!;
  await fill(search, ' pTc ');
  await act(async () => container.querySelector<HTMLButtonElement>('nav button')!.click());
  expect(navigate).toHaveBeenLastCalledWith('features', 'capabilities-ptc');

  await fill(search, '脚本');
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(navigate).toHaveBeenLastCalledWith('features', 'capability-save_run_code_script');
});

it('设置导航的分组、条目和搜索结果都显示翻译后的标签', async () => {
  const locale = getLocale();
  await act(async () => root.render(<SettingsNav value="general" onSectionChange={vi.fn()} />));
  expect(container.textContent).toContain(translate(locale, 'settings.preference'));
  expect(container.textContent).toContain(translate(locale, 'settings.universal'));
  expect(container.textContent).toContain(translate(locale, 'settings.model_service'));
  expect(container.textContent).not.toContain('settings.preference');
  expect(container.textContent).not.toContain('settings.universal');

  const search = container.querySelector<HTMLInputElement>('[role="searchbox"]')!;
  await fill(search, 'PTC');
  expect(container.textContent).toContain(translate(locale, 'settings.features'));
  expect(container.textContent).toContain(translate(locale, 'settings.programmed_tool_call_ptc'));
  expect(container.textContent).not.toContain('settings.programmed_tool_call_ptc');
});

it('discards model detection results after the API address changes', async () => {
  const provider: LlmProviderView = {
    id: 'a',
    name: 'Provider A',
    baseUrl: 'https://example.com',
    models: ['existing'],
    piProvider: null,
    enabled: true,
  };
  let finish!: (result: LlmVerifyResult) => void;
  stubLlm({
    catalog: async () => [],
    list: async () => [provider],
    verify: () =>
      new Promise<LlmVerifyResult>((resolve) => {
        finish = resolve;
      }),
  });
  await renderLlm();
  await act(async () => button('检测模型').click());
  await fill(
    container.querySelector<HTMLInputElement>('input[type="url"]')!,
    'https://other.example',
  );
  await act(async () => finish({ ok: true, message: 'old result', models: ['old-model'] }));
  expect(container.textContent).not.toContain('old result');
});

it('keeps the current provider and its draft when an earlier save finishes', async () => {
  const provider = (id: string, name: string): LlmProviderView => ({
    id,
    name,
    baseUrl: 'https://example.com',
    models: ['model'],
    piProvider: null,
    enabled: true,
  });
  const a = provider('a', 'Provider A');
  const b = provider('b', 'Provider B');
  let finishSave!: (saved: LlmProviderView) => void;
  stubLlm({
    catalog: async () => [],
    list: async () => [a, b],
    save: () =>
      new Promise<LlmProviderView>((resolve) => {
        finishSave = resolve;
      }),
  });
  await renderLlm();
  const nameA = container.querySelector<HTMLInputElement>('input')!;
  await act(async () => nameA.focus());
  await fill(nameA, 'A renamed');
  await act(async () => nameA.blur());
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((item) => item.textContent?.includes('Provider B'))!
      .click(),
  );
  const nameInput = container.querySelector<HTMLInputElement>('input')!;
  await fill(nameInput, 'B draft');
  expect(nameInput.value).toBe('B draft');
  await act(async () => finishSave(a));
  expect(container.querySelector('button[aria-current="true"]')?.textContent).toContain(
    'Provider B',
  );
  expect(container.querySelector<HTMLInputElement>('input')?.value).toBe('B draft');
});

it('adopts the versioned API base discovered while creating a provider', async () => {
  let saved: LlmSaveInput | undefined;
  stubLlm({
    catalog: async () => [],
    list: async () => [],
    verify: async () => ({
      ok: true,
      message: '连接成功，发现 1 个模型',
      models: ['mimo-v2.6-flash'],
      baseUrl: 'http://192.168.60.110:13000/v1',
    }),
    save: async (input: LlmSaveInput) => {
      saved = input;
      return { ...input, id: 'new', piProvider: null, enabled: true };
    },
  });
  await renderLlm();
  await act(async () => button('添加提供商').click());
  await fill(container.querySelector<HTMLInputElement>('input')!, '自建网关');
  await fill(
    container.querySelector<HTMLInputElement>('input[type="url"]')!,
    'http://192.168.60.110:13000/',
  );
  await fill(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'test-only');
  await act(async () => button('检测模型').click());
  expect(container.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe(
    'http://192.168.60.110:13000/v1',
  );
  await act(async () => button('一键导入').click());
  await act(async () => button('保存').click());
  expect(saved?.baseUrl).toBe('http://192.168.60.110:13000/v1');
});
