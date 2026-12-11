import { expect, it } from 'vitest';
import { commandArgumentHint } from '../../../../../src/modules/chat/view/composer/command-arguments';

it('shows argument usage after a command and completes a typed choice prefix', () => {
  expect(commandArgumentHint('/autocompact ')).toEqual({
    text: '[默认|<窗口大小>]',
    completable: false,
  });
  expect(commandArgumentHint('/重命名 ')).toEqual({ text: '<标题>', completable: false });
  expect(commandArgumentHint('/自动压缩 默')).toEqual({ text: '认', completable: true });
  expect(commandArgumentHint('/autocompact au')).toEqual({ text: 'to', completable: true });
  expect(commandArgumentHint('/自动压缩 默认')).toBeNull();
  expect(commandArgumentHint('/plan 写一份')).toBeNull();
  expect(commandArgumentHint('/connector ')).toBeNull();
  expect(commandArgumentHint('/计划')).toBeNull();
  expect(commandArgumentHint('计划 ')).toBeNull();
});
