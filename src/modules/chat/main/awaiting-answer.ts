import { t as i18nT } from '../../../core/protocol/i18n';
import { row } from '../../../core/agent/session/store';
import { notifySession } from './session-notices';

export function notifyAwaitingAnswer(sessionId: string) {
  notifySession(sessionId, i18nT('chat.need_your_answer'), row(sessionId).title);
}
