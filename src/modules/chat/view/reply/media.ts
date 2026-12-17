import { agentClient } from '../client';

const previews = new Map<string, string>();
const previewLimit = 32;

export function setChatMediaPreview(id: string, url: string | null): void {
  if (!url) return;
  previews.set(id, url);
  if (previews.size > previewLimit) previews.delete(previews.keys().next().value!);
}

export function releaseChatMedia(ids: string[]): void {
  for (const id of ids) previews.delete(id);
  if (ids.length) void agentClient['release-media']({ ids }).catch(() => {});
}

export function getChatMediaPreview(id: string): string | undefined {
  return previews.get(id);
}

export function fetchChatMediaPreview(id: string): Promise<string | null> {
  return agentClient['read-media-preview']({ id });
}
