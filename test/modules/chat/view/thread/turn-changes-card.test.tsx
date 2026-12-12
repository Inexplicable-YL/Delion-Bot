// @vitest-environment jsdom
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TurnChanges } from '../../../../../src/core/protocol/agent';

const { api, delion } = vi.hoisted(() => {
  const api = {
    'agent:read-turn-changes': vi.fn<
      (input: {
        sessionId: string;
        turnId: string;
        includeStats: boolean;
      }) => Promise<TurnChanges | null>
    >(async () => null),
    'chat:locateFile': vi.fn<(input: { sessionId: string; path: string }) => Promise<string>>(
      async () => 'E:\\workspace\\Test\\src\\app.ts',
    ),
    'chat:openInVsCode': vi.fn(async () => {}),
    'chat:revealFile': vi.fn(async () => {}),
    'review:turnRevertState': vi.fn<
      (input: { sessionId: string; turnId: string }) => Promise<string>
    >(async () => 'unsupported'),
    'review:revertTurn': vi.fn<(input: { sessionId: string; turnId: string }) => Promise<void>>(
      async () => {},
    ),
  };
  const delion = {
    bridge: {
      invoke: (channel: string, input: never) => api[channel as keyof typeof api](input),
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  window.delionBot = delion;
  return { api, delion };
});
import { TurnChangesCard } from '../../../../../src/modules/chat/view/thread/TurnChangesCard';
import { ChatTabSourceProvider } from '../../../../../src/modules/chat/view/ChatSource';

const workbench = { open: vi.fn(), openDocument: vi.fn(), close: vi.fn() };

const sessionId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4d';
let turnSeq = 0;

function turnFixture(overrides: Partial<TurnChanges> = {}): TurnChanges {
  turnSeq += 1;
  return {
    turnId: `0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4${turnSeq}`,
    cwd: 'E:\\workspace\\Test',
    startedAt: '2026-10-19T00:00:00Z',
    finishedAt: '2026-10-19T00:01:00Z',
    runStatus: 'completed',
    state: 'complete',
    warnings: [],
    files: [
      { path: 'src/app.ts', status: 'modified', beforeBytes: 10, afterBytes: 20, textDiff: true },
      { path: 'logo.png', status: 'added', beforeBytes: null, afterBytes: 5, textDiff: false },
    ],
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

async function renderCard(sessionId2: string, turnId: string, defaultOpen?: boolean) {
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatTabSourceProvider
          source={{ navigate: () => false, workbench, opensLink: () => false }}
        >
          <TurnChangesCard defaultOpen={defaultOpen} sessionId={sessionId2} turnId={turnId} />
        </ChatTabSourceProvider>
      </QueryClientProvider>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  window.delionBot = delion;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.delionBot;
  vi.clearAllMocks();
});

it('审阅与打开按解析出的标签键落位，已删除文件不提供审阅和打开', async () => {
  const turn = turnFixture({
    files: [
      { path: 'src/app.ts', status: 'modified', beforeBytes: 1, afterBytes: 2, textDiff: true },
      { path: 'gone.log', status: 'deleted', beforeBytes: 3, afterBytes: null, textDiff: true },
    ],
  });
  api['agent:read-turn-changes'].mockImplementation(async () => turn);
  await renderCard(sessionId, turn.turnId);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());

  expect(host.querySelector('li [title="src/app.ts"]')?.textContent).toBe('app.ts');
  expect(host.querySelector('li [title="src/app.ts"] + span')?.textContent).toBe('src');

  const review = host.querySelectorAll<HTMLButtonElement>('li button[type="button"]')[0]!;
  await act(async () => review.click());
  expect(workbench.open).toHaveBeenCalledWith(`review:${sessionId}:${turn.turnId}:src/app.ts`, {
    aside: true,
  });

  api['chat:locateFile'].mockResolvedValue('E:\\workspace\\Test\\src\\app.ts');
  const open = host.querySelector<HTMLButtonElement>('[title="在 Delion Bot 中打开"]')!;
  await act(async () => open.click());
  expect(api['chat:locateFile']).toHaveBeenCalledWith({ sessionId, path: 'src/app.ts' });
  await act(async () => {});
  expect(workbench.openDocument).toHaveBeenCalledWith('E:\\workspace\\Test\\src\\app.ts', {
    aside: true,
  });

  expect(host.querySelector('[data-turn-file="gone.log"] button')).toBeNull();
});

it('确认后撤销本轮改动，并显示已撤销', async () => {
  const turn = turnFixture();
  api['agent:read-turn-changes'].mockResolvedValue(turn);
  api['review:turnRevertState'].mockResolvedValue('available');
  await renderCard(sessionId, turn.turnId);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

  const undo = [...host.querySelectorAll('button')].find((button) => button.textContent === '撤销');
  await act(async () => undo!.click());
  expect(api['review:revertTurn']).not.toHaveBeenCalled();
  const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(
    (button) => button.textContent === '撤销',
  );
  await act(async () => (confirm as HTMLButtonElement).click());

  expect(api['review:revertTurn']).toHaveBeenCalledWith({ sessionId, turnId: turn.turnId });
  expect(host.textContent).toContain('已撤销');
});

it('非最后一个回复的改动卡片默认折叠', async () => {
  const turn = turnFixture();
  api['agent:read-turn-changes'].mockResolvedValue(turn);
  await renderCard(sessionId, turn.turnId);
  expect(host.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('false');
});

it('最后一个回复的改动卡片默认展开', async () => {
  const turn = turnFixture();
  api['agent:read-turn-changes'].mockResolvedValue(turn);
  await renderCard(sessionId, turn.turnId, true);
  expect(host.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('true');
});

it('普通聊天只显示共享文件名，审阅和打开使用原路径', async () => {
  const cwd = `C:\\Delion Bot\\chat-share\\${sessionId}`;
  const report = `${cwd}\\report.md`;
  const draft = `${cwd}\\notes\\draft.md`;
  const turn = turnFixture({
    cwd,
    files: [report, draft].map((path) => ({
      path,
      status: 'modified',
      beforeBytes: 1,
      afterBytes: 2,
      textDiff: true,
    })),
  });
  api['agent:read-turn-changes'].mockResolvedValue(turn);
  await renderCard(sessionId, turn.turnId);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());

  const [rootFile, nestedFile] = host.querySelectorAll('li');
  expect(rootFile!.querySelector('[title="report.md"]')?.textContent).toBe('report.md');
  expect(nestedFile!.querySelector('[title="draft.md"]')?.textContent).toBe('draft.md');
  expect(nestedFile!.textContent).not.toContain('notes');
  expect(
    [...nestedFile!.querySelectorAll('[title]')].map((element) => element.getAttribute('title')),
  ).not.toContain(draft);

  await act(async () => rootFile!.querySelector('button')!.click());
  expect(workbench.open).toHaveBeenCalledWith(`review:${sessionId}:${turn.turnId}:${report}`, {
    aside: true,
  });
  await act(async () =>
    nestedFile!.querySelector<HTMLButtonElement>('[title="在 Delion Bot 中打开"]')!.click(),
  );
  expect(api['chat:locateFile']).toHaveBeenCalledWith({
    sessionId,
    path: draft,
  });
});
