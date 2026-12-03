// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTwoFilesPatch } from 'diff';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { FileChangeDetail } from '../../../../../src/core/protocol/agent';
import { ReviewTab } from '../../../../../src/modules/review/view/tab/ReviewTab';
import { reviewTabId } from '../../../../../src/modules/review/view/tab/tab-id';
import { DocumentHostProvider, type DocumentHost } from '../../../../../src/modules/document/view';
import { useWorkspaceStore } from '../../../../../src/modules/workspace/view';
import { EditorView } from '@codemirror/view';

vi.mock('../../../../../src/modules/review/view/diff/MergeDiff', () => ({
  MergeDiff: ({ after }: { after: string }) => <code>{after}</code>,
}));

function documentHost(
  quoteToChat: DocumentHost['quoteToChat'],
  resolveImage: DocumentHost['resolveImage'] = (src) => src,
): DocumentHost {
  return {
    resolveImage,
    quoteToChat,
    acquire: async () => {},
    release: async () => true,
    edit: () => {},
    save: async () => true,
    loadDocument: async () => {
      throw new Error('应从快照或差异数据加载正文');
    },
    openLink: () => {},
    navigate: () => false,
  };
}

async function selectText(node: Node) {
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(node, 0, node, node.textContent!.length);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

const requestButton = () =>
  [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === '提出修改请求',
  );

it('历史 Markdown 默认只读预览，可切换到只读源码，且不使用当前磁盘图片', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const target = {
    kind: 'project-snapshot',
    projectId: '00000000-0000-0000-0000-000000000001',
    path: '/repo/guide.md',
    eventId: 'a'.repeat(40),
  } as const;
  const text = '# Historical\n\n![Chart](assets/chart.png)';
  client.setQueryData(['review', 'project-review', target], {
    exists: true,
    bytes: new TextEncoder().encode(text),
  });
  const resolveImage = vi.fn(() => 'delion-resource://note-asset/current.png');
  const quoteToChat = vi.fn();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <DocumentHostProvider host={documentHost(quoteToChat, resolveImage)}>
            <ReviewTab groupId="primary" tabId={reviewTabId(target)} />
          </DocumentHostProvider>
        </QueryClientProvider>,
      ),
    );
    expect(host.querySelector('article h1')?.textContent).toBe('Historical');
    expect(host.querySelector('article[contenteditable="true"]')).toBeNull();
    expect(host.querySelector('article img')?.getAttribute('src')).toBeNull();
    await selectText(host.querySelector('article h1')!.firstChild!);
    expect(requestButton()).toBeUndefined();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="源码模式"]')!.click(),
    );
    const editor = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!);
    expect(editor?.state.sliceDoc()).toBe(text);
    expect(editor?.state.readOnly).toBe(true);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="预览 Markdown"]')!.click(),
    );
    expect(host.querySelector('article h1')?.textContent).toBe('Historical');
    expect(resolveImage).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('会话 Markdown 差异可引用选中文本，切换源码保留分栏宽度', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const quoteToChat = vi.fn();
  const { workspace } = useWorkspaceStore.getState();
  useWorkspaceStore.setState({ workspace: { ...workspace, directory: '/storage' } });
  try {
    const sessionId = '00000000-0000-0000-0000-000000000001';
    const path = 'share/README.md';
    const target = {
      kind: 'version',
      sessionId,
      fromEventId: 'a'.repeat(40),
      toEventId: 'b'.repeat(40),
      path,
    } as const;
    const before = '<div align="center">Before</div>\n\n# Shared\n\nRemoved\n\n# End\n';
    const after = '<div align="center">After</div>\n\n# Shared\n\n# End\n\nAdded\n';
    const detail: FileChangeDetail = {
      path,
      before,
      after,
      patch: createTwoFilesPatch(path, path, before, after),
      status: 'modified',
      textDiff: true,
      beforeBytes: before.length,
      afterBytes: after.length,
      note: null,
    };
    client.setQueryData(['review', 'timeline-review', target], detail);
    await import('../../../../../src/modules/review/view/diff/MarkdownDiff');
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <DocumentHostProvider host={documentHost(quoteToChat)}>
            <ReviewTab groupId="primary" tabId={reviewTabId(target)} />
          </DocumentHostProvider>
        </QueryClientProvider>,
      ),
    );
    expect(
      [...host.querySelectorAll('article div[align="center"]')].map((node) => node.textContent),
    ).toEqual(['Before', 'After']);
    await selectText(host.querySelector('section[aria-label="更改后"] article mark')!.firstChild!);
    expect(requestButton()).toBeDefined();
    await act(async () => requestButton()!.click());
    expect(quoteToChat).toHaveBeenCalledExactlyOnceWith(sessionId, {
      quote: 'After',
      comment: '',
      file: { path: `/storage/chat-share/${sessionId}/README.md`, startLine: 1, endLine: 1 },
    });
    const separator = () => host.querySelector<HTMLElement>('[role="separator"]')!;
    await act(async () =>
      separator().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
    );
    const resized = separator().getAttribute('aria-valuenow');
    expect(resized).toBe('520');

    const click = (label: string) =>
      act(async () =>
        host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
      );
    const panes = host.querySelectorAll<HTMLElement>('[data-markdown-pane]');
    for (const [side, pane] of panes.entries()) {
      Object.defineProperties(pane, {
        clientHeight: { value: 90 },
        scrollHeight: { value: 600 },
      });
      const blocks = pane.querySelectorAll<HTMLElement>('[data-markdown-change]');
      for (const [index, block] of blocks.entries()) {
        vi.spyOn(block, 'getBoundingClientRect').mockImplementation(
          () => new DOMRect(0, 60 + index * (side === 0 ? 120 : 220) - pane.scrollTop, 100, 20),
        );
      }
    }
    await click('下一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([30, 30]);
    await click('下一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([150, 150]);
    await click('下一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([250, 250]);
    await click('下一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([30, 30]);
    await click('上一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([250, 250]);
    await click('上一个改动');
    expect([...panes].map((pane) => pane.scrollTop)).toEqual([150, 150]);
    await click('源码模式');
    expect(host.querySelector('code')?.textContent).toBe(after);
    expect(separator().getAttribute('aria-valuenow')).toBe(resized);
    await click('预览 Markdown 差异');
    expect(host.querySelectorAll('article')).toHaveLength(2);
    expect(separator().getAttribute('aria-valuenow')).toBe(resized);
  } finally {
    await act(async () => root.unmount());
    useWorkspaceStore.setState({ workspace });
    host.remove();
    client.clear();
    clientWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});
