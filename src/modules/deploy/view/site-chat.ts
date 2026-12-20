import { t as i18nT } from '../../../core/protocol/i18n';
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
  if (!chat.sessionId) throw new Error(i18nT('deploy.couldn_t_create_chat'));
  useSessions.getState().putChat(chat.sessionId, chat);
  addToDraft(chat.sessionId, typeof request === 'string' ? { text: request } : request);
  navigate({ page: 'chat', projectId, sessionId: chat.sessionId });
}

export const editRequest = (site: Pick<DeployedSite, 'id' | 'name' | 'title'>): Request => ({
  text: i18nT('deploy.make_these_changes_to', {
    value0: CHAT_TOKEN_CHARACTER,
  }),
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
  if (!site.projectId) throw new Error(i18nT('deploy.the_conversation_that_created'));
  await startChat(navigate, request, site.projectId);
}
