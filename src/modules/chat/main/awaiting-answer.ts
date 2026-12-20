import { row } from '../../../core/agent/session/store';
import { notifySession } from './session-notices';

export function notifyAwaitingAnswer(sessionId: string) {
  notifySession(sessionId, 'chat.need_your_answer', row(sessionId).title);
}
