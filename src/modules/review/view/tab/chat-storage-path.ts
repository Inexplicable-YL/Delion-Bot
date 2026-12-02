import { storageJoin } from '../../../workspace/view';

export function chatStoragePath(directory: string, sessionId: string, path: string): string | null {
  const [root, ...parts] = path.split('/');
  return directory && (root === 'share' || root === 'privacy')
    ? storageJoin(directory, root === 'share' ? 'chat-share' : 'chat-sessions', sessionId, ...parts)
    : null;
}
