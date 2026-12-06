import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  root: '',
  listeners: new Map<string, (event: string, file: string) => void>(),
  send: vi.fn(),
}));
vi.mock('electron', () => ({ dialog: {}, shell: {} }));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  watch: (root: string, _options: unknown, listener: (event: string, file: string) => void) => {
    mocks.listeners.set(root, listener);
    return { on() {}, close() {} };
  },
}));
vi.mock('../../../../src/modules/workspace/main/local-tree', () => ({
  getLocalWorkspaceState: async () => ({ directory: mocks.root, entries: [] }),
  searchLocalWorkspace: vi.fn(),
}));

import { provideTestHostPorts } from '../../../core/host-mock';
import { workspaceState } from '../../../../src/modules/workspace/main/actions';

beforeEach(() => {
  vi.useFakeTimers();
  mocks.root = mkdtempSync(join(tmpdir(), 'delion-office-watch-'));
  mocks.send.mockClear();
  provideTestHostPorts({ broadcaster: { send: mocks.send, subscribe: vi.fn() } });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  rmSync(mocks.root, { recursive: true, force: true });
});

it.each(['change', 'rename'])(
  'publishes ongoing Office saves in bounded batches (%s)',
  async (event) => {
    await workspaceState();
    const share = join(mocks.root, 'chat-share');
    const changed = mocks.listeners.get(share)!;
    const file = join('session', 'report.docx');
    changed(event, file);
    await vi.advanceTimersByTimeAsync(100);
    changed(event, file);
    await vi.advanceTimersByTimeAsync(100);
    expect(
      mocks.send.mock.calls.filter(([channel]) => channel === 'workspace:fileContentsChanged'),
    ).toEqual([['workspace:fileContentsChanged', [join(share, file)]]]);
    changed(event, file);
    await vi.advanceTimersByTimeAsync(200);
    expect(
      mocks.send.mock.calls.filter(([channel]) => channel === 'workspace:fileContentsChanged'),
    ).toHaveLength(2);
  },
);
