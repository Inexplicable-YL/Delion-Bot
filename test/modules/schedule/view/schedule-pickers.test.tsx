// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  ScheduleDatePicker,
  ScheduleTimePicker,
  ScheduleZonePicker,
} from '../../../../src/modules/schedule/view/SchedulePickers';
import { localDateTime } from '../../../../src/modules/schedule/view/schedule-format';

const render = async (element: ReactNode) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(element));
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    },
  };
};

const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const setInput = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

it('日期选择器可换月、选择具体日期和今天', async () => {
  const onChange = vi.fn();
  const view = await render(<ScheduleDatePicker onChange={onChange} value="2026-12-10" />);
  try {
    await act(async () => button('日期，2026-12-10').click());
    expect(document.querySelector('[aria-label="选择日期"]')).not.toBeNull();
    const label = () => document.querySelector('[aria-live="polite"]')!.textContent;
    const before = label();
    await act(async () => button('下个月').click());
    expect(label()).not.toBe(before);
    await act(async () => button('上个月').click());
    expect(label()).toBe(before);
    const day = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'UTC' }).format(
      new Date('2026-12-15T00:00:00Z'),
    );
    await act(async () => button(day).click());
    expect(onChange).toHaveBeenCalledWith('2026-12-15');
    await act(async () => button('日期，2026-12-10').click());
    await act(async () =>
      Array.from(document.querySelectorAll('button'))
        .find((item) => item.textContent === '今天')!
        .click(),
    );
    expect(onChange).toHaveBeenCalledWith(localDateTime(new Date()).slice(0, 10));
  } finally {
    await view.close();
  }
});

it('时间选择器用键盘调整时分，并支持秒', async () => {
  const onChange = vi.fn();
  const view = await render(
    <ScheduleTimePicker onChange={onChange} seconds={false} value="09:30" />,
  );
  try {
    await act(async () => button('时间，09:30').click());
    expect(document.querySelector('[aria-label="选择时间"]')).not.toBeNull();
    const hours = document.querySelectorAll('[role="listbox"]')[0]!;
    await act(async () =>
      hours.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
    expect(onChange).toHaveBeenLastCalledWith('10:30');
    const minutes = document.querySelectorAll('[role="listbox"]')[1]!;
    await act(async () =>
      minutes.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })),
    );
    expect(onChange).toHaveBeenLastCalledWith('09:00');
  } finally {
    await view.close();
  }
  const seconds = vi.fn();
  const precise = await render(<ScheduleTimePicker onChange={seconds} seconds value="09:30:15" />);
  try {
    await act(async () => button('时间，09:30:15').click());
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(3);
    await act(async () =>
      document
        .querySelectorAll('[role="listbox"]')[2]!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })),
    );
    expect(seconds).toHaveBeenLastCalledWith('09:30:59');
  } finally {
    await precise.close();
  }
});

it('时区选择器可搜索时区并记住最近使用', async () => {
  localStorage.removeItem('delion.schedule.time-zones');
  const onChange = vi.fn();
  const view = await render(<ScheduleZonePicker onChange={onChange} value="UTC" />);
  try {
    await act(async () => button('时区，UTC').click());
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索时区"]')!;
    await act(async () => setInput(search, 'tokyo'));
    const tokyo = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
      item.textContent?.includes('Asia/Tokyo'),
    )!;
    await act(async () => tokyo.click());
    expect(onChange).toHaveBeenCalledWith('Asia/Tokyo');
    expect(localStorage.getItem('delion.schedule.time-zones')).toContain('Asia/Tokyo');
    await act(async () => button('时区，UTC').click());
    const reopened = document.querySelector<HTMLInputElement>('[aria-label="搜索时区"]')!;
    await act(async () => setInput(reopened, 'zzzz'));
    expect(document.querySelector('[role="status"]')?.textContent).toContain('没有匹配的时区');
  } finally {
    await view.close();
  }
});
