import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getLocale,
  registerLocaleMessages,
  setLocale,
  subscribeLocale,
  translate,
} from '../../../src/core/protocol/i18n';
import { errorMessage } from '../../../src/core/protocol/contract';

afterEach(() => {
  setLocale('zh-CN');
});

describe('主进程 i18n 运行时', () => {
  it('保留未翻译的源文案，并支持插值与英文复数', () => {
    registerLocaleMessages('en-US', {
      '启动了 {count} 个任务': '{count, plural, one {Started # task} other {Started # tasks}}',
    });
    expect(translate('zh-CN', '启动了 {count} 个任务', { count: 2 })).toBe('启动了 2 个任务');
    expect(translate('en-US', '启动了 {count} 个任务', { count: 1 })).toBe('Started 1 task');
    expect(translate('en-US', '启动了 {count} 个任务', { count: 2 })).toBe('Started 2 tasks');
  });

  it('切换语言会通知订阅者', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLocale(listener);
    setLocale('en-US');
    expect(getLocale()).toBe('en-US');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('界面错误统一翻译消息 ID 和结构化校验消息', () => {
    const locale = getLocale();
    expect(errorMessage(new Error('settings.save_failed'))).toBe(
      translate(locale, 'settings.save_failed'),
    );
    const validation = JSON.stringify([
      { message: 'settings.save_failed' },
      { message: 'deploy.please_fill_in_the_2' },
    ]);
    expect(errorMessage(new Error(validation))).toBe(
      [
        translate(locale, 'settings.save_failed'),
        translate(locale, 'deploy.please_fill_in_the_2'),
      ].join('; '),
    );
    expect(errorMessage(new Error('untranslated failure'))).toBe('untranslated failure');
  });
});
