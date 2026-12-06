// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ remove: vi.fn(), state: vi.fn() }));
vi.mock('../../../../src/modules/workspace/view/client', () => ({
  workspaceClient: api,
  onWorkspaceEvent: () => () => {},
}));
import { EntryDialogs } from '../../../../src/modules/workspace/view/EntryDialogs';
import { useWorkspaceStore } from '../../../../src/modules/workspace/view/store';

it('keeps the shared confirmation open on failure and allows retrying', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.delionBot = {} as NonNullable<typeof window.delionBot>;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const path = '/storage/file.txt';
  useWorkspaceStore.setState({
    workspace: {
      directory: '/storage',
      entries: [{ id: path, name: 'file.txt', parentId: null, kind: 'file', path, updatedAt: '' }],
    },
    directories: {},
    directoryRequests: {},
  });
  api.remove.mockRejectedValueOnce(new Error('trash failed')).mockResolvedValue(undefined);
  api.state.mockResolvedValue({ directory: '/storage', entries: [] });
  const onClose = vi.fn();
  const onRemoved = vi.fn();
  try {
    await act(async () =>
      root.render(
        <EntryDialogs
          request={{ action: 'remove', id: path }}
          onClose={onClose}
          onRemoved={onRemoved}
        />,
      ),
    );
    const dialog = document.querySelector('[role="alertdialog"]')!;
    const confirm = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === '移动到回收站',
    )!;
    expect(api.remove).not.toHaveBeenCalled();
    await act(async () => confirm.click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('trash failed');
    expect(onClose).not.toHaveBeenCalled();
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(api.remove).toHaveBeenLastCalledWith(path);
    expect(onRemoved).toHaveBeenCalledExactlyOnceWith(new Set());
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete window.delionBot;
    vi.unstubAllGlobals();
  }
});
