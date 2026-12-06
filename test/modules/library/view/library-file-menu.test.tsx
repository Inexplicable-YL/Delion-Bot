// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LibraryFileMenu } from '../../../../src/modules/library/view/LibraryFileMenu';
import type { LibraryItem } from '../../../../src/modules/library/contract';

let host: HTMLDivElement;
let root: Root;
const item: LibraryItem = {
  path: '/share/report.docx',
  name: 'report.docx',
  folder: '',
  size: 2048,
  createdAt: '2026-12-01T00:00:00.000Z',
  modifiedAt: '2026-12-06T01:00:00.000Z',
  sessionId: 'session',
  sessionTitle: '文档整理',
  source: 'share',
};
const onRename = vi.fn();
const onToggleFavorite = vi.fn();
const onOpenChat = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const render = (props: Partial<ComponentProps<typeof LibraryFileMenu>> = {}) =>
  act(async () =>
    root.render(
      <LibraryFileMenu
        path={item.path}
        item={item}
        newFile={false}
        favorite={false}
        onRename={onRename}
        onToggleFavorite={onToggleFavorite}
        onOpenChat={onOpenChat}
        {...props}
      />,
    ),
  );
const option = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (element) => element.textContent === label,
  )!;
async function open() {
  await act(async () =>
    host
      .querySelector('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}

it('renames the newly created file through the title menu', async () => {
  await render({ newFile: true });
  await open();
  await act(async () => option('重命名').click());
  await vi.waitFor(() => expect(onRename).toHaveBeenCalledWith(item));
});

it('opens file metadata and its associated session for an existing file', async () => {
  await render();
  await open();
  await act(async () => option('文件信息').click());
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
  const details = document.querySelector('[role="dialog"]')!;
  expect(Array.from(details.querySelectorAll('time')).map((time) => time.dateTime)).toEqual([
    item.modifiedAt,
    item.createdAt,
  ]);
  await act(async () =>
    details
      .querySelector('section button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
  expect(onOpenChat).toHaveBeenCalledOnce();
});

it.each([false, true])('toggles the favorite action when favorite is %s', async (favorite) => {
  await render({ favorite });
  await open();
  await act(async () => option(favorite ? '从收藏夹移除' : '添加到收藏夹').click());
  expect(onToggleFavorite).toHaveBeenCalledOnce();
});

it('opens the associated session from the title menu', async () => {
  await render();
  await open();
  await act(async () => option('打开所在会话').click());
  await vi.waitFor(() => expect(onOpenChat).toHaveBeenCalledOnce());
});
