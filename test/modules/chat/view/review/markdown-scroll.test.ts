// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { synchronizeMarkdownScroll } from '../../../../../src/modules/chat/view/review/markdown-scroll';

afterEach(() => vi.unstubAllGlobals());

it('synchronizes either direction through corresponding blocks and document edges', () => {
  let resize = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(onResize: () => void) {
        resize = onResize;
      }
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  const pane = (height: number, offsets: number[]) => {
    const element = document.createElement('div');
    element.dataset.markdownPane = '';
    Object.defineProperties(element, {
      clientHeight: { value: 100 },
      scrollHeight: { value: height },
    });
    offsets.forEach((_, index) => {
      const anchor = document.createElement('p');
      anchor.dataset.markdownAnchor = String(index);
      const measure = () => new DOMRect(0, offsets[index]! - element.scrollTop, 100, 20);
      vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(measure);
      vi.spyOn(anchor, 'getClientRects').mockImplementation(() => {
        const rect = measure();
        return Object.assign([rect], { item: () => rect });
      });
      element.append(anchor);
    });
    container.append(element);
    return element;
  };
  const original = pane(500, [100, 200]);
  const modifiedOffsets = [100, 700];
  const modified = pane(1000, modifiedOffsets);
  const scroll = (element: HTMLElement, top: number) => {
    element.scrollTop = top;
    element.dispatchEvent(new Event('scroll'));
  };

  const detach = synchronizeMarkdownScroll(container);
  scroll(original, 200);
  expect(modified.scrollTop).toBe(700);
  modifiedOffsets[1] = 720;
  resize();
  expect(modified.scrollTop).toBe(720);
  scroll(modified, 720);
  expect(original.scrollTop).toBe(200);
  scroll(modified, 410);
  expect(original.scrollTop).toBe(150);
  scroll(original, 400);
  expect(modified.scrollTop).toBe(900);
  scroll(modified, 0);
  expect(original.scrollTop).toBe(0);
  detach?.disconnect();
  scroll(original, 100);
  expect(modified.scrollTop).toBe(0);
});
