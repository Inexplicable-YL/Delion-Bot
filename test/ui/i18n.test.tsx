// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getLocale,
  registerLocaleMessages,
  setLocale,
  subscribeLocale,
  t,
  translate,
} from '../../src/ui/i18n';

afterEach(() => {
  setLocale('zh-CN');
});

describe('界面 i18n 运行时', () => {
  it('未注册翻译时保留源文案，并支持参数与英文复数', () => {
    expect(t('未翻译的消息')).toBe('未翻译的消息');
    expect(t('已暂停至 {time}', { time: '09:00' })).toBe('已暂停至 09:00');
    registerLocaleMessages('en-US', {
      '已有 {count} 个文件': '{count, plural, one {# file} other {# files}}',
    });
    expect(translate('en-US', '已有 {count} 个文件', { count: 1 })).toBe('1 file');
    expect(translate('en-US', '已有 {count} 个文件', { count: 3 })).toBe('3 files');
    expect(translate('zh-CN', '已有 {count} 个文件', { count: 3 })).toBe('已有 3 个文件');
  });

  it('切换语言会通知订阅者，并同步到 DOM', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLocale(listener);
    setLocale('en-US');
    setLocale('en-US');
    expect(getLocale()).toBe('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
