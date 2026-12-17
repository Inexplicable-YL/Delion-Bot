import type { Navigate } from '../../../app/module';
import { agentClient, useChatDrafts, useSessions } from '../../chat/view';
import { siteTitle, type DeployedSite } from '../contract';

function addToDraft(sessionId: string, request: string) {
  const drafts = useChatDrafts.getState();
  const prompt = drafts.drafts[sessionId]?.prompt;
  drafts.update(sessionId, { prompt: [prompt, request].filter(Boolean).join('\n') });
}

export async function startChat(
  navigate: Navigate,
  request: string,
  projectId: string | null = null,
) {
  const chat = await agentClient['create-session']({ projectId });
  if (!chat.sessionId) throw new Error('会话创建失败');
  useSessions.getState().putChat(chat.sessionId, chat);
  addToDraft(chat.sessionId, request);
  navigate({ page: 'chat', projectId, sessionId: chat.sessionId });
}

export const editRequest = (site: Pick<DeployedSite, 'name' | 'title'>) =>
  `对网站「${siteTitle(site)}」进行这些更改：`;

export async function editSite(navigate: Navigate, site: DeployedSite) {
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
