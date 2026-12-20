// @vitest-environment jsdom
import { expect, it } from 'vitest';

it('升级后保留已保存的显示设置，新增项取默认值', async () => {
  localStorage.setItem(
    'nisyro.chat.display',
    JSON.stringify({
      state: { expandTrace: true, showContext: false, plainText: true },
      version: 0,
    }),
  );
  const { useChatDisplay } = await import('../../../../src/modules/chat/view/display-settings');
  expect(useChatDisplay.getState()).toMatchObject({
    expandTrace: true,
    showContext: false,
    plainText: true,
    changesCard: 'detailed',
  });
});
