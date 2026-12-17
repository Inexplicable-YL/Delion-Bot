import { beforeEach, expect, it, vi } from 'vitest';
import { CHAT_TOKEN_CHARACTER } from '../../../../src/core/protocol/chat-input';

type Draft = { prompt: string; tokens: { at: number; token: unknown }[] };

const state = vi.hoisted(() => ({ drafts: {} as Record<string, Draft> }));

vi.mock('../../../../src/modules/chat/view', () => ({
  agentClient: {
    'open-session': async ({ sessionId }: { sessionId: string }) => ({
      sessionId,
      projectId: null,
    }),
  },
  useSessions: { getState: () => ({ putChat: () => {} }) },
  useChatDrafts: {
    getState: () => ({
      drafts: state.drafts,
      update: (id: string, patch: Partial<Draft>) => {
        state.drafts[id] = { prompt: '', tokens: [], ...state.drafts[id], ...patch };
      },
    }),
  },
}));

const { editSite } = await import('../../../../src/modules/deploy/view/site-chat');

const site = {
  id: '6b1f0c1e-1d2a-4c55-9f0e-1a2b3c4d5e6f',
  name: 'reading-club',
  title: '周六读书会',
  sessionId: 'chat-1',
  projectId: null,
} satisfies Parameters<typeof editSite>[1];

beforeEach(() => {
  state.drafts = {};
});

it('puts one highlighted site token in the composer however often 编辑 is pressed', async () => {
  const navigate = vi.fn();
  await editSite(navigate, site);
  await editSite(navigate, site);
  const draft = state.drafts['chat-1']!;
  expect(draft.prompt).toBe(`对 ${CHAT_TOKEN_CHARACTER} 进行这些更改：`);
  expect(draft.tokens).toEqual([
    { at: 2, token: { kind: 'site', id: site.id, name: '周六读书会' } },
  ]);
  expect(navigate).toHaveBeenCalledWith({ page: 'chat', projectId: null, sessionId: 'chat-1' });
});

it('adds the site token on a new line after what the user already typed', async () => {
  state.drafts['chat-1'] = { prompt: '先看看首页', tokens: [] };
  await editSite(vi.fn(), site);
  const draft = state.drafts['chat-1']!;
  expect(draft.prompt).toBe(`先看看首页\n对 ${CHAT_TOKEN_CHARACTER} 进行这些更改：`);
  expect(draft.prompt[draft.tokens[0]!.at]).toBe(CHAT_TOKEN_CHARACTER);
});
