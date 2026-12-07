// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'delion.session.drafts';

it('adds a captured region as a model-readable image while preserving the user draft', async () => {
  const { appendChatImage, useChatDrafts } = await loadFresh();
  const { matchChatImageTokens } = await import('../../../../../src/core/protocol/chat-input');
  const image = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'region.png',
    size: 100,
    kind: 'image' as const,
    previewUrl: null,
  };
  useChatDrafts.getState().update('document', { prompt: 'Change the heading' });
  appendChatImage('document', image);
  const prompt = useChatDrafts.getState().drafts.document!.prompt;
  expect(prompt.startsWith('Change the heading')).toBe(true);
  expect(matchChatImageTokens(prompt).map((match) => match[2])).toEqual([image.id]);
  expect(useChatDrafts.getState().attachments.document).toBeUndefined();
  useChatDrafts.getState().clear('document');
});

function loadFresh(): Promise<
  typeof import('../../../../../src/modules/chat/view/composer/drafts')
> {
  vi.resetModules();
  return import('../../../../../src/modules/chat/view/composer/drafts');
}

describe('useChatDrafts 启动加载', () => {
  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    vi.resetModules();
  });

  it('合法 prompt 保留，未知字段忽略，形状损坏的条目与旁问草稿丢弃', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        s1: { prompt: '你好', references: [{ key: 'k', title: '笔记' }] },
        s2: { prompt: 'x', references: 'oops' },
        s3: 'junk',
        s4: { prompt: 42, references: [] },
        s5: { prompt: 'y', references: [{ key: 1, title: 't' }] },
        s6: { prompt: 'z', references: [{ key: 'source:1', title: '资料' }] },
        s7: { prompt: 'w' },
        'sidechat:p1': { prompt: '旁问草稿' },
      }),
    );
    const { useChatDrafts } = await loadFresh();
    expect(useChatDrafts.getState().drafts).toEqual({
      s1: { prompt: '你好' },
      s2: { prompt: 'x' },
      s5: { prompt: 'y' },
      s6: { prompt: 'z' },
      s7: { prompt: 'w' },
    });
  });

  it('整体非对象或非法 JSON 时回退空表', async () => {
    localStorage.setItem(STORAGE_KEY, '[1,2]');
    const first = await loadFresh();
    expect(first.useChatDrafts.getState().drafts).toEqual({});

    localStorage.setItem(STORAGE_KEY, '{broken');
    const second = await loadFresh();
    expect(second.useChatDrafts.getState().drafts).toEqual({});
  });

  it('回复评论随草稿重启保留；评论形状损坏时只丢评论、保留正文', async () => {
    const comments = [{ quote: '原文片段', comment: '为什么？' }];
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        s1: { prompt: '', comments },
        s2: { prompt: '正文', comments: [{ quote: '片段' }] },
        s3: { prompt: '正文', comments: 'oops' },
      }),
    );
    const { useChatDrafts } = await loadFresh();
    expect(useChatDrafts.getState().drafts).toEqual({
      s1: { prompt: '', comments },
      s2: { prompt: '正文' },
      s3: { prompt: '正文' },
    });
  });
});

describe('removing uploaded files from drafts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    localStorage.removeItem(STORAGE_KEY);
  });

  it.each(['attachment', 'image'] as const)(
    'removes only matching pending %s cards after the file reaches the trash',
    async (kind) => {
      const { addChatUploadToDraft, removeChatUpload, useChatDrafts } = await loadFresh();
      const { chatClient, agentClient } =
        await import('../../../../../src/modules/chat/view/client');
      const stage = vi.spyOn(chatClient, 'stageUpload');
      const remove = vi.spyOn(chatClient, 'removeUpload');
      const release = vi.spyOn(agentClient, 'release-media').mockResolvedValue(undefined);
      const sessionId = crypto.randomUUID();
      const path = '/uploads/report.txt';
      const otherPath = '/uploads/other/report.txt';
      const id = crypto.randomUUID();
      const otherId = crypto.randomUUID();
      stage.mockResolvedValueOnce({ id, name: 'report.txt', size: 1, kind, previewUrl: null });
      stage.mockResolvedValueOnce({
        id: otherId,
        name: 'report.txt',
        size: 1,
        kind,
        previewUrl: null,
      });
      useChatDrafts.getState().update(sessionId, { prompt: 'keep this text' });
      await addChatUploadToDraft(sessionId, path);
      await addChatUploadToDraft(sessionId, otherPath);
      const before = useChatDrafts.getState();
      remove.mockRejectedValueOnce(new Error('trash failed'));
      await expect(removeChatUpload({ sessionId, path })).rejects.toThrow('trash failed');
      expect(useChatDrafts.getState()).toBe(before);
      expect(release).not.toHaveBeenCalled();

      remove.mockResolvedValueOnce(undefined);
      await removeChatUpload({ sessionId, path });
      const state = useChatDrafts.getState();
      expect(state.drafts[sessionId]?.uploads).toEqual({ [otherId]: otherPath });
      if (kind === 'attachment') {
        expect(state.attachments[sessionId]?.map((item) => item.id)).toEqual([otherId]);
        expect(state.drafts[sessionId]?.prompt).toBe('keep this text');
      } else {
        expect(state.drafts[sessionId]?.prompt).toContain('keep this text');
        expect(state.drafts[sessionId]?.prompt).not.toContain(id);
        expect(state.drafts[sessionId]?.prompt).toContain(otherId);
      }
      expect(release).toHaveBeenCalledExactlyOnceWith({ ids: [id] });
      state.clear(sessionId);
      state.setAttachments(sessionId, []);
      const sent = useChatDrafts.getState();
      remove.mockResolvedValueOnce(undefined);
      await removeChatUpload({ sessionId, path: otherPath });
      expect(useChatDrafts.getState()).toBe(sent);
      expect(release).toHaveBeenCalledOnce();
    },
  );
});
