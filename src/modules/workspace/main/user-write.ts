import { userChatWrite } from '../../../core/agent/files/chat-files';
import { userProjectWrite } from '../../../core/agent/files/project-capture';

export function userFileWrite<T>(
  paths: string[],
  work: () => T,
  operation?: Parameters<typeof userChatWrite>[2],
): T {
  return userChatWrite(paths, () => userProjectWrite(paths, work, operation), operation);
}
