import { userChatWrite } from '../../../core/agent/chat-files';
import { userProjectWrite } from '../../../core/agent/project-capture';

export function userFileWrite<T>(
  paths: string[],
  work: () => T,
  operation?: Parameters<typeof userChatWrite>[2],
): T {
  return userChatWrite(paths, () => userProjectWrite(paths, work, operation), operation);
}
