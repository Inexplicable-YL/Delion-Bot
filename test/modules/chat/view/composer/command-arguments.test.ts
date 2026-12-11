import { expect, it } from 'vitest';
import { commandArgumentHint } from '../../../../../src/modules/chat/view/composer/command-arguments';

it('shows argument usage after a command and completes a typed choice prefix', () => {
  expect(commandArgumentHint('/permission ')).toEqual({
    text: '[计划模式|请求批准|自动批准|完全访问]',
    completable: false,
  });
  expect(commandArgumentHint('/重命名 ')).toEqual({ text: '<标题>', completable: false });
  expect(commandArgumentHint('/权限 自动')).toEqual({ text: '批准', completable: true });
  expect(commandArgumentHint('/permission p')).toEqual({ text: 'lan', completable: true });
  expect(commandArgumentHint('/permission au')).toEqual({
    text: 'to-approval',
    completable: true,
  });
  expect(commandArgumentHint('/permission plan')).toBeNull();
  expect(commandArgumentHint('/plan 写一份')).toBeNull();
  expect(commandArgumentHint('/reload ')).toBeNull();
  expect(commandArgumentHint('/permission')).toBeNull();
  expect(commandArgumentHint('权限 ')).toBeNull();
});
