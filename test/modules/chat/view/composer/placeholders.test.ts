import { expect, it } from 'vitest';
import { pickChatPlaceholder } from '../../../../../src/modules/chat/view/composer/placeholders';

it('保留旧占位文案并在候选中随机选择', () => {
  expect(pickChatPlaceholder(() => 0)).toBe('chat.how_can_i_help');
  expect(pickChatPlaceholder(() => 0.999)).toBe('chat.placeholder_plan_build_debug');
  expect(pickChatPlaceholder(() => 0.5)).not.toBe('chat.how_can_i_help');
});
