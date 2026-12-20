import { t as i18nT } from '../../../core/protocol/i18n';
import { usableLlmProviders } from '../../../core/agent/model/providers';
import type { PermissionMode } from '../../../core/protocol/agent';
import { askSession } from '../../../core/agent/session/run';
import {
  insertSession,
  listSessions,
  preloadPi,
  row,
  sessionCwd,
  storeTitle,
} from '../../../core/agent/session/store';

export function schedulableChats(projectId: string | null) {
  return listSessions(projectId, '', true).map(({ id, title }) => ({
    sessionId: id,
    title,
    projectId,
  }));
}

export function scheduledChat(sessionId: string) {
  const session = row(sessionId);
  if (session.archived || session.parent_id)
    throw new Error(i18nT('chat.please_select_an_available'));
  return { sessionId, projectId: session.project_id, title: session.title };
}

export function createScheduledChat(projectId: string | null, title: string) {
  if (!usableLlmProviders().length) throw new Error(i18nT('chat.please_configure_and_enable'));
  sessionCwd(projectId, null);
  const sessionId = insertSession(projectId);
  storeTitle(sessionId, title);
  return { sessionId, projectId, title };
}

export async function sendScheduledMessage(
  sessionId: string,
  request: { title: string; prompt: string; manual: boolean; permission: PermissionMode | null },
  signal: AbortSignal,
  onDelivered: () => void,
) {
  await preloadPi();
  const chat = await askSession(
    sessionId,
    {
      text: i18nT('chat.automation_task', {
        value0: request.manual ? i18nT('chat.manual_operation') : '',
        value1: request.title,
        value2: request.prompt,
      }),
      attachments: [],
      context: [],
      comments: [],
      scheduled: { title: request.title, manual: request.manual },
    },
    undefined,
    { signal, onDelivered, ...(request.permission && { mode: request.permission }) },
  );
  const reply = chat.messages.findLast((message) => message.role === 'assistant');
  return reply?.content.trim() || null;
}
