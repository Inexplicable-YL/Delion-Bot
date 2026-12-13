// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { defaultSessionPreferences } from '../../../../../src/core/protocol/session-preferences';
import { ConversationSection } from '../../../../../src/modules/settings/view/agent/ConversationSection';

it('自定义审查准则改动后才能保存，保存时提交草稿', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const save = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ConversationSection
          data={{ ...defaultSessionPreferences, reviewRules: '检查 SQL 注入' }}
          save={save}
          isPending={false}
        />
      </QueryClientProvider>,
    ),
  );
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
  expect(save).toHaveBeenCalledWith(
    { reviewRules: '检查 SQL 注入\n不允许吞掉异常' },
    expect.anything(),
  );
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
