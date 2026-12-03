// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';

const invoke = vi.hoisted(() => {
  const invoke = vi.fn();
  const subscribe = () => () => {};
  window.delionBot = {
    bridge: { invoke, subscribe },
  } as unknown as NonNullable<typeof window.delionBot>;
  return invoke;
});
import { useDocumentDrafts } from '../../../../src/modules/document/view';
import { runUpdateAction, useUpdateState } from '../../../../src/modules/update/view';
import { chatImageToken } from '../../../../src/core/protocol/chat-input';
import {
  registerChatAttachmentCheck,
  useChatDrafts,
  useRuns,
} from '../../../../src/modules/chat/view';
import { useWorkbenchLayout } from '../../../../src/app/renderer/workbench/layout-store';
import { saveWorkspace } from '../../../../src/app/renderer/shell/save-workspace';
import { dismissToast, toasts } from '../../../../src/ui/Toast';

const originalSave = useDocumentDrafts.getState().save;
let install: Mock<() => Promise<unknown>>;
let saveLayout: () => Promise<unknown>;
let releases: (() => void)[];

beforeEach(() => {
  vi.resetAllMocks();
  releases = [];
  install = vi.fn(async () => ({}));
  saveLayout = async () => {};
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'update:install') return install();
    if (channel === 'workspace:saveLayout') return saveLayout();
  });
  useDocumentDrafts.setState({ drafts: {} });
  useChatDrafts.setState({ drafts: { session: { prompt: '未发送文字' } } });
  useWorkbenchLayout.setState({ ready: false, owner: null });
  useUpdateState.setState({ preparingInstall: false, beforeInstall: saveWorkspace });
  useRuns.setState({ bySession: {} });
});

afterEach(() => {
  for (const release of releases) release();
  useDocumentDrafts.setState({ drafts: {}, save: originalSave });
  useChatDrafts.setState({ drafts: {} });
  useRuns.setState({ bySession: {} });
  for (const toast of toasts()) dismissToast(toast.id);
  useUpdateState.setState({ preparingInstall: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('保存所有文件草稿和邮件、写入聊天与布局后才安装', async () => {
  const order: string[] = [];
  useDocumentDrafts.setState({
    drafts: {
      a: { content: {} as never, text: 'a', saved: '', saving: false, error: null },
      b: { content: {} as never, text: 'b', saved: '', saving: false, error: null },
    },
    save: async (key) => {
      order.push(key);
      const drafts = useDocumentDrafts.getState().drafts;
      useDocumentDrafts.setState({
        drafts: { ...drafts, [key]: { ...drafts[key]!, saved: drafts[key]!.text } },
      });
      return true;
    },
  });
  useWorkbenchLayout.setState({ ready: true, owner: { kind: 'session', id: 's1' } });
  install = vi.fn(async () => {
    expect(useUpdateState.getState().preparingInstall).toBe(true);
    expect(JSON.parse(localStorage.getItem('delion.session.drafts')!)).toEqual({
      session: { prompt: '未发送文字' },
    });
    order.push('install');
    return {};
  });
  saveLayout = async () => order.push('layout');
  expect(await runUpdateAction('install')).toBe(true);
  expect(order).toEqual(['a', 'b', 'layout', 'install']);
  expect(useUpdateState.getState().preparingInstall).toBe(false);
});

it.each(['layout', 'storage', 'attachment', 'image', 'run'])(
  '%s 未能安全保存时不安装，并解除编辑锁',
  async (failure) => {
    if (failure === 'layout') {
      useWorkbenchLayout.setState({ ready: true, owner: { kind: 'session', id: 's1' } });
      saveLayout = async () => {
        throw new Error('disk');
      };
    }
    if (failure === 'storage')
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new Error('quota');
      });
    if (failure === 'attachment') releases.push(registerChatAttachmentCheck(() => true));
    if (failure === 'image')
      useChatDrafts.setState({
        drafts: {
          session: {
            prompt: chatImageToken('11111111-1111-4111-8111-111111111111', 'image'),
          },
        },
      });
    if (failure === 'run')
      useRuns.setState({ bySession: { session: { runId: 'run', status: 'running' } } });
    expect(await runUpdateAction('install')).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(useUpdateState.getState().preparingInstall).toBe(false);
    expect(toasts()[0]?.variant).toBe('error');
    if (failure === 'image') {
      expect(await runUpdateAction('install')).toBe(false);
      expect(install).not.toHaveBeenCalled();
    }
  },
);

it('安装器启动失败的返回快照不当作成功', async () => {
  install = vi.fn(async () => ({ phase: 'error', failedAt: 'install', reason: 'failed' }));
  expect(await runUpdateAction('install')).toBe(false);
});
