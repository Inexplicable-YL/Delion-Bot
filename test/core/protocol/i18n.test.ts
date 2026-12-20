import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getLocale,
  registerLocaleMessages,
  setLocale,
  subscribeLocale,
  translate,
} from '../../../src/core/protocol/i18n';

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
});
