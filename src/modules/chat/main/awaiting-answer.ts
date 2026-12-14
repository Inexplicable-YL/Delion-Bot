import { row } from '../../../core/agent/session/store';
import { notifySession } from './session-notices';

export function notifyAwaitingAnswer(sessionId: string) {
  notifySession(sessionId, '需要你的回答', row(sessionId).title);
}
