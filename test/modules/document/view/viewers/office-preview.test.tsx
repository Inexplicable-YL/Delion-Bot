// @vitest-environment jsdom
import { act, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderOffice, type OfficeInstance } from 'office-lite';
import { OfficePreview } from '../../../../../src/modules/document/view/viewers/OfficePreview';
import { DocumentZoomControls } from '../../../../../src/ui/DocumentToolbar';

vi.mock('office-lite', () => ({ renderOffice: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const render = vi.mocked(renderOffice);
const toolbar = () => null;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const open = (renderToolbar: (controls?: ReactNode) => ReactNode = toolbar) =>
  act(async () => {
    root.render(
      <OfficePreview url="delion-resource://workspace/slides" toolbar={renderToolbar}>
        <button data-fallback="">legacy preview</button>
      </OfficePreview>,
    );
  });

it('uses office-lite first and destroys its instance when closed', async () => {
  const destroy = vi.fn();
  render.mockImplementation(async (container) => {
    container.textContent = 'slide contents';
    return { warnings: [], destroy };
  });
  await open();
  expect(host.textContent).toContain('slide contents');
  expect(host.querySelector('[data-fallback]')).toBeNull();
  expect(render).toHaveBeenCalledOnce();
  const signal = render.mock.calls[0]![2]!.signal!;
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  expect(destroy).toHaveBeenCalledOnce();
});

it('opens the legacy preview when office-lite rejects', async () => {
  render.mockRejectedValue(new Error('unsupported document'));
  await open();
  expect(host.querySelector('[data-fallback]')).not.toBeNull();
});

it('destroys a pending instance that resolves after closing', async () => {
  let finish!: (instance: OfficeInstance) => void;
  render.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await open();
  await act(async () => root.render(null));
  const destroy = vi.fn();
  await act(async () => finish({ warnings: [], destroy }));
  expect(destroy).toHaveBeenCalledOnce();
});

it.each(['pl-slide', 'dl-page'])(
  'fits %s pages until manually zoomed and can resume fitting',
  async (pageClass) => {
    let viewportWidth = 768;
    let resize!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    render.mockImplementation(async (container) => {
      const page = document.createElement('div');
      page.className = pageClass;
      page.style.width = '1280px';
      container.append(page);
      Object.defineProperty(container.parentElement, 'clientWidth', { get: () => viewportWidth });
      return { warnings: [], destroy: vi.fn() };
    });
    let controls!: ComponentProps<typeof DocumentZoomControls>;
    await open((element) => {
      if (isValidElement<ComponentProps<typeof DocumentZoomControls>>(element))
        controls = element.props;
      return null;
    });
    expect(controls.onFit).toBeTypeOf('function');
    const initialZoom = controls.zoom;
    viewportWidth = 390;
    await act(async () => resize());
    expect(controls.zoom).toBeLessThan(initialZoom);
    await act(async () => controls.onReset());
    expect(controls.zoom).toBe(1);
    viewportWidth = 1024;
    await act(async () => resize());
    expect(controls.zoom).toBe(1);
    await act(async () => controls.onFit!());
    expect(controls.zoom).toBeGreaterThan(initialZoom);
    expect(render).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(disconnect).toHaveBeenCalledOnce();
  },
);
