import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '' }));
state.root = mkdtempSync(join(tmpdir(), 'nisyro-chat-media-'));
vi.mock('electron', () => ({
  app: { getPath: () => state.root },
  nativeImage: {},
  dialog: {},
  protocol: {},
}));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  readDisabledSkills: () => new Set(),
}));
import { provideTestHostPorts } from '../../../core/host-mock';
import { registerDocumentReader } from '../../../../src/core/capabilities/documents';
import { stageChatMedia } from '../../../../src/core/agent/files/media';
import { chatMediaResponse } from '../../../../src/modules/chat/main/reply-image';

beforeEach(() => provideTestHostPorts({ paths: { userData: () => state.root } }));
registerDocumentReader({
  skill: 'document-reading',
  dependency: () => ({ status: 'ready' }),
  verify: async () => {},
  prepare: async () => {
    throw new Error('用例不准备文档');
  },
});
afterAll(() => rmSync(state.root, { recursive: true, force: true }));

const request = (id: string, range?: string) => {
  const url = new URL(`nisyro-resource://chat-media/${id}`);
  return chatMediaResponse(new Request(url, range ? { headers: { range } } : undefined), url);
};

it('附件预览：文档按区间读取，文本附件整份返回', async () => {
  const pdf = stageChatMedia('报告.pdf', Buffer.from('%PDF-1.7 0123456789'));
  const partial = await request(pdf.id, 'bytes=0-7');
  expect(partial.status).toBe(206);
  expect(await partial.text()).toBe('%PDF-1.7');

  const note = stageChatMedia('记录.md', Buffer.from('# 标题'));
  expect(await (await request(note.id)).text()).toBe('# 标题');
});
