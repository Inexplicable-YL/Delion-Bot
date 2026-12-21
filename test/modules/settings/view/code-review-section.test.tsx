// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { defaultSessionPreferences } from '../../../../src/core/protocol/session-preferences';

const { invoke } = vi.hoisted(() => {
  const invoke = vi.fn();
  const bridge = { invoke, subscribe: () => () => {} };
  Object.assign(window, { nisyro: { bridge } });
  return { invoke };
});
import { CodeReviewSection } from '../../../../src/modules/settings/view/CodeReviewSection';

it('自定义审查准则改动后才能保存，保存时提交草稿', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'settings:sessionPreferences')
      return { ...defaultSessionPreferences, reviewRules: '检查 SQL 注入' };
    if (channel === 'settings:setSessionPreferences') return defaultSessionPreferences;
    throw new Error(channel);
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <CodeReviewSection />
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const rules = host.querySelector<HTMLTextAreaElement>('[aria-label="自定义审查准则"]')!;
  const button = [...host.querySelectorAll('button')].find(
    ({ textContent }) => textContent === '保存',
  )!;
  expect(rules.value).toBe('检查 SQL 注入');
  expect(button.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      rules,
      '检查 SQL 注入\n不允许吞掉异常',
    );
    rules.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(invoke).toHaveBeenCalledWith('settings:setSessionPreferences', {
    reviewRules: '检查 SQL 注入\n不允许吞掉异常',
  });
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
