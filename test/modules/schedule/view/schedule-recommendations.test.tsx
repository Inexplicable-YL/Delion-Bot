// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ScheduleRecommendations } from '../../../../src/modules/schedule/view/ScheduleRecommendations';

it('选择推荐任务时提交创建指令，禁用时不可点击', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onChoose = vi.fn();
  try {
    await act(async () => {
      root.render(<ScheduleRecommendations disabled={false} onChoose={onChoose} />);
    });
    const options = Array.from(host.querySelectorAll('button'));
    expect(options.length).toBeGreaterThan(0);
    await act(async () => options[0]!.click());
    expect(onChoose).toHaveBeenCalledWith(expect.stringContaining('请创建「'));
    await act(async () => {
      root.render(<ScheduleRecommendations disabled onChoose={onChoose} />);
    });
    expect(Array.from(host.querySelectorAll('button')).every((button) => button.disabled)).toBe(
      true,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
