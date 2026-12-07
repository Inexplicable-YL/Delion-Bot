// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ capture: vi.fn(), stage: vi.fn() }));
vi.mock('../../../../../src/modules/document/view/client', () => ({
  documentClient: { stageRegionImage: mocks.stage },
}));
vi.mock('../../../../../src/modules/document/view/viewers/capture-document-region', () => ({
  captureDocumentRegion: mocks.capture,
}));

vi.mock('../../../../../src/modules/document/view/edit/SelectionToolbar', () => ({
  SelectionToolbar: ({ onRequestChange }: { onRequestChange: () => void }) => (
    <button onClick={onRequestChange}>Request</button>
  ),
}));

import {
  DocumentSelection,
  documentRegionLocation,
} from '../../../../../src/modules/document/view/viewers/DocumentSelection';

it('locates a region within the correct PDF page after scrolling and scaling', () => {
  const root = document.createElement('div');
  root.innerHTML = '<div class="page" data-page-number="3"></div>';
  const page = root.firstElementChild as HTMLElement;
  page.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 100, y: -200, width: 800, height: 1000 });
  const location = documentRegionLocation(root, { x: 300, y: 100, width: 400, height: 200 });
  expect(location).toContain('3');
  expect(location).toContain('25%');
  expect(location).toContain('30%');
  expect(location).toContain('75%');
  expect(location).toContain('50%');
});

it('identifies the active spreadsheet and excludes an old hidden document version', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<div aria-hidden="true"><div class="dl-page"></div></div><div class="xl-root"><button class="xl-tab on">Budget</button><table class="xl-grid"></table></div>';
  for (const page of root.querySelectorAll<HTMLElement>('.dl-page, .xl-grid'))
    page.getBoundingClientRect = () => DOMRect.fromRect({ width: 100, height: 100 });
  const location = documentRegionLocation(root, { x: 10, y: 10, width: 20, height: 20 });
  expect(location).toContain('Budget');
  expect(location.split('\n')).toHaveLength(1);
});

it('adds selected document text and its location to a change request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onQuote = vi.fn();
  try {
    await act(async () =>
      root.render(
        <DocumentSelection path="/project/report.docx" title="report.docx" onQuote={onQuote}>
          {
            <div data-document-content="">
              <div className="dl-page">Selected paragraph</div>
            </div>
          }
        </DocumentSelection>,
      ),
    );
    const page = host.querySelector('.dl-page') as HTMLElement;
    page.getBoundingClientRect = () => DOMRect.fromRect({ width: 100, height: 100 });
    const range = document.createRange();
    range.selectNodeContents(page);
    range.getBoundingClientRect = () => DOMRect.fromRect({ x: 10, y: 10, width: 40, height: 20 });
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () => page.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    await act(async () => host.querySelector('button')!.click());
    expect(onQuote).toHaveBeenCalledWith({
      preview: 'Selected paragraph',
      quote: expect.stringContaining('Selected paragraph'),
      comment: '',
    });
    expect(onQuote.mock.calls[0]![0].quote).toContain('/project/report.docx');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    window.getSelection()?.removeAllRanges();
    vi.unstubAllGlobals();
  }
});

it.each([
  { handle: null, x: 0, y: 0, expected: { x: 20, y: 30, width: 100, height: 80 } },
  { handle: '调整选框右下角', x: 240, y: 240, expected: { x: 20, y: 30, width: 180, height: 170 } },
  { handle: '调整选框左边', x: 5, y: 80, expected: { x: 5, y: 30, width: 115, height: 80 } },
])(
  'captures the directly selected region after resizing with $handle',
  async ({ handle, x, y, expected }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const caret = Object.getOwnPropertyDescriptor(document, 'caretRangeFromPoint');
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: () => null,
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const onQuote = vi.fn();
    const image = { id: 'image', name: 'region.png', kind: 'image', previewUrl: null };
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.capture.mockReset().mockResolvedValue(bytes);
    mocks.stage.mockReset().mockResolvedValue(image);
    try {
      await act(async () =>
        root.render(
          <DocumentSelection path="/project/slides.pptx" title="slides.pptx" onQuote={onQuote}>
            <div data-document-content="">
              <div className="pl-slide" />
            </div>
          </DocumentSelection>,
        ),
      );
      const wrapper = host.firstElementChild as HTMLElement;
      const page = host.querySelector('.pl-slide') as HTMLElement;
      wrapper.getBoundingClientRect = page.getBoundingClientRect = () =>
        DOMRect.fromRect({ width: 200, height: 200 });
      wrapper.setPointerCapture = vi.fn();
      wrapper.hasPointerCapture = () => true;
      wrapper.releasePointerCapture = vi.fn();
      await act(async () =>
        page.dispatchEvent(
          new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 20, clientY: 30 }),
        ),
      );
      await act(async () =>
        wrapper.dispatchEvent(
          new MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 110 }),
        ),
      );
      await act(async () =>
        wrapper.dispatchEvent(
          new MouseEvent('pointerup', { bubbles: true, clientX: 120, clientY: 110 }),
        ),
      );
      if (handle) {
        await act(async () =>
          host
            .querySelector(`[aria-label="${handle}"]`)!
            .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })),
        );
        await act(async () =>
          wrapper.dispatchEvent(
            new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }),
          ),
        );
        await act(async () =>
          wrapper.dispatchEvent(
            new MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }),
          ),
        );
      }
      await act(async () => host.querySelector('button')!.click());
      expect(mocks.capture).toHaveBeenCalledWith(page, expected);
      expect(mocks.stage).toHaveBeenCalledWith(bytes);
      expect(onQuote).toHaveBeenCalledWith(
        { quote: expect.stringContaining('slides.pptx'), preview: expect.any(String), comment: '' },
        image,
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      if (caret) Object.defineProperty(document, 'caretRangeFromPoint', caret);
      else Reflect.deleteProperty(document, 'caretRangeFromPoint');
      vi.unstubAllGlobals();
    }
  },
);
