import type { Navigate } from '../../../app/module';
import {
  CHAT_TOKEN_CHARACTER,
  chatInputText,
  type ChatToken,
} from '../../../core/protocol/chat-input';
import { agentClient, useChatDrafts, useSessions } from '../../chat/view';
import { siteTitle, type DeployedSite } from '../contract';

type Request = { text: string; token?: ChatToken };

function addToDraft(sessionId: string, { text, token }: Request) {
  const drafts = useChatDrafts.getState();
  const draft = drafts.drafts[sessionId];
  const prompt = draft?.prompt ?? '';
  const tokens = draft?.tokens ?? [];
  const siteId = token?.kind === 'site' ? token.id : null;
  const already = siteId
    ? tokens.some(({ token: item }) => item.kind === 'site' && item.id === siteId)
    : prompt.includes(text);
  if (already) return;
  const before = prompt ? `${prompt}\n` : '';
  const at = chatInputText(before).length + text.indexOf(CHAT_TOKEN_CHARACTER);
  drafts.update(sessionId, {
    prompt: before + text,
    tokens: token ? [...tokens, { at, token }] : tokens,
  });
}

export async function startChat(
  navigate: Navigate,
  request: string | Request,
  projectId: string | null = null,
) {
  const chat = await agentClient['create-session']({ projectId });
  if (!chat.sessionId) throw new Error('会话创建失败');
  useSessions.getState().putChat(chat.sessionId, chat);
  addToDraft(chat.sessionId, typeof request === 'string' ? { text: request } : request);
  navigate({ page: 'chat', projectId, sessionId: chat.sessionId });
}

export const editRequest = (site: Pick<DeployedSite, 'id' | 'name' | 'title'>): Request => ({
  text: `对 ${CHAT_TOKEN_CHARACTER} 进行这些更改：`,
  token: { kind: 'site', id: site.id, name: siteTitle(site) },
});

export async function editSite(
  navigate: Navigate,
  site: Pick<DeployedSite, 'id' | 'name' | 'title' | 'sessionId' | 'projectId'>,
) {
  const request = editRequest(site);
  const earlier = site.sessionId
    ? await agentClient['open-session']({ sessionId: site.sessionId }).catch(() => null)
    : null;
  if (earlier?.sessionId) {
    useSessions.getState().putChat(earlier.sessionId, earlier);
    addToDraft(earlier.sessionId, request);
    navigate({ page: 'chat', projectId: earlier.projectId, sessionId: earlier.sessionId });
    return;
  }
  if (!site.projectId)
    throw new Error('做这个网站的对话已经不在了，新对话打不开它的文件，没法接着改。');
  await startChat(navigate, request, site.projectId);
}
