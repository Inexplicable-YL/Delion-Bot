// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderOffice, type OfficeInstance } from 'office-lite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileThumbnail } from '../../../../../src/modules/document/view/viewers/FileThumbnail';

vi.mock('office-lite', () => ({ renderOffice: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
const render = vi.mocked(renderOffice);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
    queueMicrotask(callback);
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const open = (name: string, url = 'delion-resource://library/file') =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <FileThumbnail name={name} url={url} size={1024} fallback={<span role="status" />} />
      </QueryClientProvider>,
    ),
  );

it.each([
  { extension: 'docx', page: 'dl-page' },
  { extension: 'pptx', page: 'pl-slide' },
  { extension: 'xlsx', page: 'xl-paper' },
])(
  'uses office-lite for $extension cards and releases the live document when closed',
  async ({ extension, page }) => {
    const destroy = vi.fn();
    render.mockImplementation(async (container) => {
      const paper = document.createElement('div');
      paper.className = page;
      paper.style.width = '800px';
      paper.style.height = '1100px';
      const image = document.createElement('img');
      image.alt = 'document artwork';
      paper.append(image);
      container.append(paper);
      return { warnings: [], destroy };
    });
    await open(`example.${extension}`);
    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.calls[0]![1]).toBe('delion-resource://library/file');
    expect(host.querySelector('img[alt="document artwork"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(destroy).not.toHaveBeenCalled();
    const signal = render.mock.calls[0]![2]!.signal!;
    await act(async () => root.render(null));
    expect(signal.aborted).toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
  },
);

it('releases a document that finishes rendering after its card was removed', async () => {
  let finish!: (instance: OfficeInstance) => void;
  render.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await open('example.docx');
  await act(async () => root.render(null));
  const destroy = vi.fn();
  await act(async () => finish({ warnings: [], destroy }));
  expect(destroy).toHaveBeenCalledOnce();
});
